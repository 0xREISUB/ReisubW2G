// HLS (m3u8) ayrıştırma ve proxy için yeniden yazma.

export function parseAttrs(str) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let m;
  while ((m = re.exec(str))) {
    let v = m[2];
    if (v.startsWith('"')) v = v.slice(1, -1);
    out[m[1].toUpperCase()] = v;
  }
  return out;
}

export const isMaster = (text) => /#EXT-X-STREAM-INF/i.test(text);
export const isPlaylistText = (text) => text.trimStart().startsWith('#EXTM3U');

const abs = (u, base) => {
  try {
    return new URL(u, base).href;
  } catch {
    return u;
  }
};

export function parseMaster(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const variants = [];
  const media = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = parseAttrs(line.slice(18));
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j++;
      const uri = lines[j]?.trim();
      if (!uri) continue;
      const [w, h] = (a.RESOLUTION || '').split('x').map(Number);
      variants.push({
        url: abs(uri, baseUrl),
        bandwidth: Number(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH || 0),
        width: w || 0,
        height: h || 0,
        codecs: a.CODECS || '',
        frameRate: Number(a['FRAME-RATE'] || 0),
        audio: a.AUDIO || null,
        subtitles: a.SUBTITLES || null,
      });
      i = j;
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttrs(line.slice(13));
      media.push({
        type: (a.TYPE || '').toUpperCase(),
        groupId: a['GROUP-ID'] || '',
        name: a.NAME || a.LANGUAGE || 'Bilinmeyen',
        language: (a.LANGUAGE || '').toLowerCase(),
        default: a.DEFAULT === 'YES',
        autoselect: a.AUTOSELECT === 'YES',
        forced: a.FORCED === 'YES',
        channels: a.CHANNELS || '',
        url: a.URI ? abs(a.URI, baseUrl) : null,
      });
    }
  }
  // En yüksek çözünürlük, sonra en yüksek bant genişliği önce
  variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  return { variants, media };
}

export function parseMedia(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const segments = [];
  let dur = 0;
  let t = 0;
  let seq = 0;
  let targetDuration = 0;
  let version = 3;
  let endList = false;
  let br = null;
  let nextOffset = 0;
  let mapUrl = null;
  let encrypted = false;
  // Canlı yayını biriktirirken her segmentle birlikte gereken etiketler (URI'ler mutlak)
  let keyLine = null;
  let mapLine = null;
  let disc = false;
  let pdt = null;
  const absUri = (l) => l.replace(/URI="([^"]*)"/, (_, u) => `URI="${abs(u, baseUrl)}"`);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      dur = parseFloat(line.slice(8)) || 0;
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = Number(line.split(':')[1]) || 0;
    } else if (line.startsWith('#EXT-X-VERSION:')) {
      version = Number(line.split(':')[1]) || 3;
    } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      seq = Number(line.split(':')[1]) || 0;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      endList = true;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const [len, off] = line.slice(17).split('@').map(Number);
      const start = Number.isFinite(off) ? off : nextOffset;
      br = `${start}-${start + len - 1}`;
      nextOffset = start + len;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(line.slice(11));
      if (a.URI) mapUrl = abs(a.URI, baseUrl);
      mapLine = absUri(line);
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(line.slice(11));
      if (a.METHOD && a.METHOD !== 'NONE') encrypted = true;
      keyLine = a.METHOD && a.METHOD !== 'NONE' ? absUri(line) : null;
    } else if (line.startsWith('#EXT-X-DISCONTINUITY') && !line.startsWith('#EXT-X-DISCONTINUITY-')) {
      disc = true;
    } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      pdt = line;
    } else if (!line.startsWith('#')) {
      segments.push({ url: abs(line, baseUrl), duration: dur, start: t, seq: seq++, br, key: keyLine, map: mapLine, disc, pdt });
      disc = false;
      pdt = null;
      t += dur;
      dur = 0;
      br = null;
    }
  }
  return { segments, targetDuration, endList, totalDuration: t, mapUrl, encrypted, version };
}

// Byterange'i "offset-length" biçiminden HTTP Range'e çevirir
const brFromAttr = (v) => {
  const [len, off] = v.split('@').map(Number);
  return `${off || 0}-${(off || 0) + len - 1}`;
};

/**
 * Playlist'teki tüm URI'leri proxy URL'lerine çevirir.
 * mapper(absUrl, kind, br) -> string; kind: 'playlist' | 'segment' | 'key' | 'init'
 * opts.dropSubtitles: master'daki altyazı gruplarını kaldırır (altyazıyı kendimiz çiziyoruz)
 */
export function rewritePlaylist(text, baseUrl, mapper, opts = {}) {
  const master = isMaster(text);
  const lines = text.split(/\r?\n/);
  const out = [];
  let br = null;
  let nextOffset = 0;
  let expectVariantUri = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF') || line.startsWith('#EXT-X-SESSION-DATA')) continue;
      if (line.startsWith('#EXT-X-BYTERANGE:')) {
        const [len, off] = line.slice(17).split('@').map(Number);
        const start = Number.isFinite(off) ? off : nextOffset;
        br = `${start}-${start + len - 1}`;
        nextOffset = start + len;
        continue; // aralığı URL'ye gömüyoruz
      }
      if (line.startsWith('#EXT-X-MEDIA:') && opts.dropSubtitles && /TYPE=SUBTITLES/i.test(line)) continue;
      let l = line;
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        expectVariantUri = true;
        if (opts.dropSubtitles) l = l.replace(/,?SUBTITLES="[^"]*"/i, '');
      }
      if (/URI="/.test(l)) {
        let kind = 'key';
        if (l.startsWith('#EXT-X-MEDIA:')) kind = 'playlist';
        else if (l.startsWith('#EXT-X-MAP:')) kind = 'init';
        else if (l.startsWith('#EXT-X-KEY:') || l.startsWith('#EXT-X-SESSION-KEY:')) kind = 'key';
        else if (l.startsWith('#EXT-X-PRELOAD-HINT') || l.startsWith('#EXT-X-PART')) kind = 'segment';
        let mapBr = null;
        if (kind === 'init') {
          const m = l.match(/BYTERANGE="([^"]+)"/);
          if (m) {
            mapBr = brFromAttr(m[1]);
            l = l.replace(/,?BYTERANGE="[^"]+"/, '');
          }
        }
        l = l.replace(/URI="([^"]*)"/, (_, u) => `URI="${mapper(abs(u, baseUrl), kind, mapBr)}"`);
      }
      out.push(l);
    } else {
      const kind = master || expectVariantUri ? 'playlist' : 'segment';
      out.push(mapper(abs(line, baseUrl), kind, br));
      br = null;
      expectVariantUri = false;
    }
  }
  return out.join('\n') + '\n';
}

export const resLabel = (h) => (h ? `${h}p` : '?');
