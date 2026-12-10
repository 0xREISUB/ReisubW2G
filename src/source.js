// Seçilen video kaynağı: HLS/MP4 proxy, 400 MB önbellek ve ön-yükleme (prefetch).
import { parseMaster, parseMedia, isMaster, rewritePlaylist, resLabel } from './playlist.js';
import { upstreamFetch, upstreamText, probeSize, sanitizeHeaders } from './upstream.js';
import { Ladder } from './ladder.js';
import { LiveList } from './live.js';
import { mergeSegmentedVtt, anyToCues, toVtt, guessLang, LANG_NAMES } from './subtitles.js';

// Segmentin başına eklenmiş sahte başlığı (PNG/JPEG/GIF vb.) atıp gerçek TS/fMP4 verisini bulur
export function unwrapMedia(buf) {
  const none = { buf, stripped: 0 };
  if (buf.length < 1024) return none;
  if (buf[0] === 0x47 && buf[188] === 0x47) return none;
  const box = buf.toString('latin1', 4, 8);
  if (['ftyp', 'styp', 'moof', 'sidx', 'moov', 'emsg', 'prft'].includes(box)) return none;
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return none; // ADTS ses
  if (buf.toString('latin1', 0, 3) === 'ID3') return none;
  const lim = Math.min(buf.length - 400, 1 << 16);
  for (let o = 1; o < lim; o++) {
    if (buf[o] === 0x47 && buf[o + 188] === 0x47 && buf[o + 376] === 0x47) return { buf: buf.subarray(o), stripped: o, kind: 'ts' };
  }
  for (let o = 1; o < lim; o++) {
    const t = buf.toString('latin1', o + 4, o + 8);
    if (t === 'ftyp' || t === 'styp' || t === 'moof') {
      const size = buf.readUInt32BE(o);
      if (size >= 8 && o + size <= buf.length) return { buf: buf.subarray(o), stripped: o, kind: 'mp4' };
    }
  }
  return none;
}

const REFUSE_MS = 20000; // geri çevrilen parçayı yeniden denemeden önce bekleme
const CHUNK = 2 * 1024 * 1024; // MP4 için parça boyutu
const CONCURRENCY = 4;
const MB = 1024 * 1024;

const segKey = (url, br) => (br ? `${url}|${br}` : url);
const fmtTime = (s) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? h + ':' : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export class Source {
  constructor(room, cand, externalSubs = []) {
    this.room = room;
    this.cache = room.cache;
    this.kind = cand.kind; // 'hls' | 'file'
    // Aynı odada yeni kaynak gelince oynatma adresi aynı kalır; oynatıcı bunu görüp yeniden yüklensin
    this.sid = Math.random().toString(36).slice(2, 10);
    this.url = cand.url;
    this.headers = sanitizeHeaders(cand.headers);
    this.candidate = cand;
    this.variants = [];
    this.audios = [];
    this.subtitles = [];
    this.duration = cand.duration || 0;
    this.live = !!cand.live;
    this.segInfo = new Map(); // segKey -> { t, dur, track }
    this.mediaLists = new Map(); // playlist url -> parsed
    this.playlistText = new Map(); // playlist url -> { text, at }
    this.tracks = []; // prefetch edilen listeler: { name, url, list }
    this.externalSubs = externalSubs;
    this.prefetch = {
      running: false, done: false, aheadSec: 0, aheadBytes: 0, rateBps: 0, totalSegs: 0, cachedSegs: 0,
      fetched: 0, failed: 0, lastMilestone: 0, budgetFull: false,
    };
    this.rateWin = [];
    this.cooling = new Map(); // ön-yüklemede başarısız parça -> { n, until }: kuyruğu tıkamasın
    // Kaynağın 401/403 ile geri çevirdiği parçalar kısa süre hatırlanır: izleyicilerin oynatıcıları aynı
    // parçayı art arda yeniden denediğinde kaynağa gidilmez (CDN'lerin çok-istek korumasını tetikler)
    this.refused = new Map(); // anahtar -> { until, err }
    this.listUse = new Map(); // canlı: izleyicilerin istediği liste adresi -> son istek zamanı
    // Eklentinin, site sekmesi açıkken ilettiği güncel başlıklar (sunucu adına göre) ve adresler
    this.hostHeaders = new Map(); // host -> { cookie, referer, ... }
    this.fetchUrl = new Map(); // ilk adres -> aynı yoldaki güncel adres
    this.active = 0;
    this.stopped = false;
    this.cache.scorer = (meta) => this.#score(meta);
  }

  // Tahliye puanı: büyük olan önce atılır
  #score(meta) {
    if (!meta || meta.t === undefined) return 5e5;
    if (meta.t < 0) return -1e9; // init/anahtar: asla önce atma
    const pos = this.room.position();
    if (meta.t + (meta.dur || 0) < pos - 15) return 1e6 + (pos - meta.t); // geride kalanlar
    return meta.t - pos; // ileridekilerin en uzağı
  }

  summary() {
    return {
      kind: this.kind,
      url: this.url,
      title: this.room.capture?.pageTitle || '',
      duration: this.duration,
      live: this.live,
      liveDelay: this.liveDelay || 0,
      ladder: this.ladder ? this.ladder.rungs.map((r) => r.height) : [],
      variants: this.variants.map((v) => ({ height: v.height, width: v.width, bandwidth: v.bandwidth, codecs: v.codecs })),
      best: this.kind === 'file' ? 'Orijinal dosya' : this.variants[0] ? resLabel(this.variants[0].height) : '?',
      audios: this.audios.map(({ url, ...a }) => a),
      subtitles: this.subtitles.map(({ url, text, cues, building, headers, vtt, ...s }) => ({ ...s, ready: !!cues })),
      size: this.size || 0,
      sid: this.sid,
      playUrl: this.kind === 'hls' ? `/hls/${this.room.id}/master.m3u8` : `/file/${this.room.id}/media`,
    };
  }

  async init() {
    const n = this.room.notify.bind(this.room);
    if (this.kind === 'hls') {
      const { text, finalUrl } = this.candidate.inlineText
        ? { text: this.candidate.inlineText, finalUrl: this.url }
        : await upstreamText(this.url, this.headers);
      if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Kaynak bir m3u8 playlist değil (HTML ya da hata sayfası döndü)');
      if (this.candidate.inlineText) n('info', 'Gizli playlist kullanılıyor', 'Sayfanın bellekte oluşturduğu m3u8 sunucuya alındı; göreli yollar çerçeve adresine göre çözülüyor');
      this.url = finalUrl;
      this.masterRaw = text;
      let m = null;
      if (isMaster(text)) {
        m = parseMaster(text, finalUrl);
        this.variants = m.variants;
        const best = m.variants[0];
        n('success', 'En yüksek çözünürlük seçildi', `${m.variants.length} varyant: ${m.variants.map((v) => resLabel(v.height)).join(', ')} → ön-yükleme ${resLabel(best.height)} (${(best.bandwidth / 1e6).toFixed(1)} Mbps)`);
        const groupAudios = m.media.filter((x) => x.type === 'AUDIO' && (!best.audio || x.groupId === best.audio));
        this.audios = groupAudios.map((a, i) => ({
          id: i, name: a.name, lang: a.language, default: a.default, channels: a.channels, url: a.url,
          label: `${a.name}${a.language ? ` (${LANG_NAMES[a.language] || a.language})` : ''}`,
        }));
        const seen = new Set();
        for (const s of m.media.filter((x) => x.type === 'SUBTITLES' && x.url)) {
          const k = `${s.name}|${s.language}`;
          if (seen.has(k)) continue;
          seen.add(k);
          this.subtitles.push({
            id: `h${this.subtitles.length}`, origin: 'hls', name: s.name, lang: s.language || guessLang(s.name),
            default: s.default, forced: s.forced, url: s.url,
          });
        }
        await this.#loadTrack('video', best.url);
        const defAudio = this.audios.find((a) => a.default) || this.audios[0];
        if (defAudio?.url) await this.#loadTrack('audio', defAudio.url);
        if (this.audios.length) n('info', 'Ses parçaları', this.audios.map((a) => a.label).join(' · '));
      } else {
        this.variants = [{ height: this.candidate.maxHeight || 0, width: 0, bandwidth: 0, codecs: '' }];
        await this.#loadTrack('video', finalUrl, text);
        n('info', 'Tek çözünürlüklü HLS', 'Master playlist yok; tek varyant kullanılacak');
      }
      const v = this.tracks[0]?.list;
      this.duration = v?.totalDuration || this.duration;
      this.live = v ? !v.endList : false;
      if (this.live) await this.#goLive(m);
      if (v?.encrypted) n('info', 'Şifreli segmentler (AES-128)', 'Anahtar da proxy üzerinden iletilecek');
      await this.#buildLadder();
    } else {
      const p = await probeSize(this.url, this.headers);
      this.size = p.size;
      this.type = p.type || 'video/mp4';
      this.rangeOk = p.rangeOk;
      this.variants = [{ height: 0, width: 0, bandwidth: 0, codecs: this.type }];
      n('info', 'Doğrudan video dosyası', `${(p.size / MB).toFixed(0)} MB, ${this.type}${p.rangeOk ? '' : ' — Range yok, önbellek devre dışı'}`);
    }
    for (const s of this.externalSubs) this.addExternalSubtitle(s.name, s.lang, s.text, 'site');
    if (this.subtitles.length) {
      n('info', 'Altyazılar', this.subtitles.map((s) => `${s.name}${s.lang ? ` [${s.lang}]` : ''}`).join(' · '));
      this.#buildAllSubs();
    } else {
      n('info', 'Altyazı bulunamadı', 'Altyazı dosyasını elle ekleyebilirsin (Altyazı ekle)');
    }
  }

  // Tek çözünürlük geldiyse alt kaliteleri sunucuda üret (720p, 480p, 360p, 144p…)
  async #buildLadder() {
    try {
      const l = await Promise.race([Ladder.create(this), new Promise((r) => setTimeout(() => r(null), 20000))]);
      if (!l) return;
      this.ladder = l;
      const v = this.variants[0];
      const rungs = l.rungs.map((r) => r.height + 'p').join(', ');
      if (this.variants.length > 1) {
        this.room.notify('success', 'Alt kaliteler eklendi', `Bağlantısı canlıya yetişmeyenler için ${rungs} sunucuda küçültülerek sunulacak`);
        return;
      }
      Object.assign(v, { height: l.height, width: l.width });
      this.room.notify('success', 'Alt kaliteler eklendi', `Kaynak yalnızca ${l.height}p veriyor; ${rungs} sunucuda küçültülerek sunulacak. Seçen olursa hazırlanır.`);
    } catch (e) {
      this.room.notify('debug', 'Alt kaliteler üretilemedi', e.message);
    }
  }

  async #loadTrack(name, url, text) {
    if (!text) ({ text, finalUrl: url } = await upstreamText(url, this.headers));
    const list = parseMedia(text, url);
    this.mediaLists.set(url, list);
    this.#register(list, name);
    const tr = this.tracks.find((t) => t.name === name);
    if (tr) Object.assign(tr, { url, list });
    else this.tracks.push({ name, url, list });
    this.room.notify('debug', `Playlist yüklendi (${name})`, `${list.segments.length} segment, ${fmtTime(list.totalDuration)}${list.endList ? '' : ' (canlı)'}`);
    return list;
  }

  #register(list, track) {
    for (const s of list.segments) this.segInfo.set(segKey(s.url, s.br), { t: s.start, dur: s.duration, track });
    if (list.mapUrl) this.segInfo.set(list.mapUrl, { t: -1, track });
  }

  // ---- Canlı yayın ----
  // Kaynağın kayan penceresi yerine oda açıldığından beri büyüyen listeler. Bütün kaliteler ve ses
  // parçaları aynı sıra numarasından başlar; 0. saniye yayının en güncel anının birkaç segment gerisi.
  async #goLive(m) {
    this.liveLists = new Map();
    const best = m?.variants[0];
    const vUrl = best ? best.url : this.url;
    const vll = await this.#liveList(vUrl, null, 'video');
    if (!vll.segments.length) throw new Error('Canlı yayın listesi boş');
    this.liveBase = { seq: vll.segments[0].seq };
    const defAudio = this.audios.find((a) => a.default) || this.audios[0];
    const others = new Set([...(m?.variants || []).map((x) => x.url), ...(m?.media || []).filter((x) => x.type === 'AUDIO' && x.url).map((x) => x.url)]);
    others.delete(vUrl);
    await Promise.allSettled([...others].map((u) => this.#liveList(u, this.liveBase, u === defAudio?.url ? 'audio' : 'other')));
    this.tracks = [{ name: 'video', url: vUrl, list: vll }];
    const all = defAudio?.url && this.liveLists.get(defAudio.url);
    if (all?.loaded) this.tracks.push({ name: 'audio', url: defAudio.url, list: all });
    this.duration = vll.totalDuration;
    // hls.js canlıda en güncel anın ~3 segment gerisinde durur; oda da en fazla bu kadar ileri gidebilir
    this.liveDelay = Math.max(6, 3 * (vll.targetDuration || 2));
    const hlsSubs = this.subtitles.filter((x) => x.origin === 'hls').length;
    if (hlsSubs) this.subtitles = this.subtitles.filter((x) => x.origin !== 'hls');
    this.room.notify('success', 'Canlı yayın', `Herkes yayını kendi hızında, bağlantısının izin verdiği kadar yakından izler; durdurmak ve geri sarmak kişiseldir.${hlsSubs ? ' · Yayının kendi altyazıları canlıda kullanılamıyor' : ''}`);
  }

  async #liveList(url, base, track = 'other') {
    let ll = this.liveLists.get(url);
    if (!ll) {
      ll = new LiveList(url);
      ll.track = track;
      this.liveLists.set(url, ll);
    }
    await this.#refreshLive(ll, base);
    return ll;
  }

  #refreshLive(ll, base = this.liveBase) {
    ll.refreshing ||= (async () => {
      const r = await upstreamText(this.#real(ll.url), this.#hdr(ll.url));
      if (!r.text.trimStart().startsWith('#EXTM3U')) throw new Error('canlı liste m3u8 değil');
      const added = ll.merge(parseMedia(r.text, r.finalUrl), base);
      ll.refreshedAt = Date.now();
      ll.fails = 0;
      const tr = this.tracks.find((t) => t.list === ll);
      for (const x of ll.segments.slice(ll.segments.length - added)) this.segInfo.set(segKey(x.url, x.br), { t: x.start, dur: x.duration, track: tr?.name || ll.track });
      if (ll.mapUrl) this.segInfo.set(ll.mapUrl, { t: -1 });
    })()
      .catch((e) => {
        ll.refreshedAt = Date.now();
        ll.fails = (ll.fails || 0) + 1;
        this.noteUpstream(e);
        throw e;
      })
      .finally(() => { ll.refreshing = null; });
    return ll.refreshing;
  }

  #liveTick() {
    const vll = this.tracks[0]?.list;
    for (const ll of this.liveLists.values()) {
      if (ll.endList) continue;
      const every = Math.max(1.5, (ll.targetDuration || 2) * 0.8) * 1000 * Math.min(8, 2 ** (ll.fails || 0));
      if (Date.now() - (ll.refreshedAt || 0) < every) continue;
      this.#refreshLive(ll).catch((e) => {
        if (ll === vll && ll.fails === 3) this.room.notify('warn', 'Canlı yayın listesi alınamıyor', e.message);
      });
    }
    this.duration = vll.totalDuration;
    if (vll.endList) {
      const pos = this.room.livePos();
      this.live = false;
      this.room.notify('info', 'Canlı yayın bitti', `Kaydedilen ${fmtTime(this.duration)} izlenebilir (tamponda kalan kadarı)`);
      this.room.liveEnded(Math.min(pos, this.duration));
    }
  }

  async switchAudio(url) {
    const tr = this.tracks.find((t) => t.name === 'audio');
    if (!tr || tr.url === url) return;
    if (this.liveLists) {
      if (!this.liveLists.has(url)) return;
      Object.assign(tr, { url, list: await this.#liveList(url) });
      return;
    }
    await this.#loadTrack('audio', url).catch((e) => this.room.notify('error', 'Ses parçası yüklenemedi', e.message));
    this.room.notify('info', 'Ön-yükleme sesi değişti', 'Sunucu tamponu artık oda varsayılan ses parçasını dolduruyor');
  }

  // ---- Eklentiden tazeleme ----
  // Site çerezleri ve imzalı adresler zamanla eskir; tarayıcı bunları kendiliğinden yeniler. Eklenti, yayın
  // gönderilen sekme açık kaldıkça güncellerini iletir; burada yayını sıfırlamadan kullanılır.
  #hdr(url) {
    let host = '';
    try { host = new URL(url).host; } catch {}
    const h = this.hostHeaders.get(host);
    return h ? { ...this.headers, ...h } : this.headers;
  }
  #real(url) {
    return this.fetchUrl.get(url) || url;
  }
  refreshFromExtension({ items = [], hosts = {} }) {
    let n = 0;
    for (const [host, h] of Object.entries(hosts).slice(0, 30)) {
      this.hostHeaders.set(host.toLowerCase(), h);
      n++;
    }
    const pathKey = (u) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return ''; } };
    const originals = [this.url, ...(this.liveLists ? this.liveLists.keys() : []), ...this.subtitles.filter((s) => s.url).map((s) => s.url)];
    for (const it of items.slice(0, 60)) {
      const k = pathKey(it.url);
      if (!k) continue;
      for (const o of originals) {
        if (o !== it.url && pathKey(o) === k) {
          this.fetchUrl.set(o, it.url);
          n++;
        }
      }
    }
    if (!n) return 0;
    // Erişim yüzünden bekleyen parçalar hemen yeniden denensin
    for (const [k, c] of this.cooling) if (c.until !== Infinity) this.cooling.delete(k);
    if (Date.now() - (this.refreshNoted || 0) > 600000) {
      this.refreshNoted = Date.now();
      this.room.notify('info', 'Eklenti bağlantıyı tazeliyor', 'Video sitesinin sekmesi açık kaldıkça güncel çerezler ve bağlantılar sunucuya iletiliyor');
    }
    return n;
  }

  // ---- Erişim reddi ----
  // Kaynak art arda 401/403 verirse (site oturumu kapanmış ya da süresi dolmuş) ham hatalar yerine tek uyarı.
  // Başarılı bir parça gelince uyarı kalkar.
  noteUpstream(err) {
    if (!err) {
      if (this.denied) {
        this.denied = 0;
        this.refused.clear(); // kaynak yeniden veriyor: reddedilenler de hemen denensin
        this.room.notify('success', 'Yayın sitesine erişim geri geldi', 'Parçalar yeniden alınıyor');
      }
      this.denyCount = 0;
      return;
    }
    if (err.status !== 401 && err.status !== 403) return;
    const now = Date.now();
    // Her ret döneminin ilk cevabını kaydet: bir sonraki seferde nedeni görülebilsin
    if (err.info && !this.denied && now - (this.denyInfoAt || 0) > 120000) {
      this.denyInfoAt = now;
      const h = Object.entries(err.info.headers).map(([k, v]) => `${k}: ${v}`).join(' · ');
      this.room.notify('debug', `Kaynak HTTP ${err.status} cevabı`, `${h || 'başlık yok'}${err.info.body ? ` — "${err.info.body}"` : ''}`.slice(0, 600));
    }
    this.denyCount = (now - (this.lastDenyAt || 0) < 30000 ? this.denyCount || 0 : 0) + 1;
    this.lastDenyAt = now;
    if (this.denyCount >= 3 && !this.denied) {
      this.denied = now;
      // Canlı yayın CDN'leri (TRT: CloudFront) aynı adresten gelen fazla isteği bir süre geri çevirebiliyor
      if (this.live) this.room.notify('warn', 'Yayın sitesi parçaları vermiyor', `Kaynak sunucu HTTP ${err.status} ile isteklerimizi geri çeviriyor; büyük ihtimalle çok istek koruması. Sunucu istekleri seyreltiyor, genellikle birkaç dakikada kendiliğinden düzelir. 5 dakikadan uzun sürerse video sayfasını yenileyip eklentiden yeniden gönder.`);
      else this.room.notify('error', 'Yayın sitesi erişimi kesti', `Kaynak sunucu HTTP ${err.status} veriyor: sitenin oturumu kapanmış ya da süresi dolmuş olabilir. Video sayfasını yenileyip eklentiden yeniden gönder. İzlerken o sekmeyi açık tutmak kesilmeyi önleyebilir.`);
    }
  }

  // ---- HLS proxy ----
  proxyUrl(abs, kind, br) {
    const base = `/hls/${this.room.id}/${kind === 'playlist' ? 'pl' : 'seg'}`;
    return `${base}?u=${encodeURIComponent(abs)}${br ? `&br=${br}` : ''}`;
  }

  masterPlaylist() {
    const text = this.masterRaw;
    const map = (u, k, br) => this.proxyUrl(u, k, br);
    if (this.liveLists && !isMaster(text) && !this.ladder) return rewritePlaylist(this.tracks[0].list.text(), this.url, map);
    if (!this.ladder) return rewritePlaylist(text, this.url, map, { dropSubtitles: true });
    const l = this.ladder;
    if (isMaster(text)) {
      const audio = /AUDIO="([^"]*)"/.exec(text.split(/\r?\n/).find((x) => x.startsWith('#EXT-X-STREAM-INF:')) || '')?.[1];
      return rewritePlaylist(text, this.url, map, { dropSubtitles: true }).trimEnd() + '\n' + l.streamInfs(audio).join('\n') + '\n';
    }
    // Master yoktu: orijinali ve küçültülmüşleri içeren bir master yaz. Orijinal ilk sırada (başlangıç kalitesi).
    const video = this.tracks.find((t) => t.name === 'video');
    if (!this.playlistText.has(video.url)) this.playlistText.set(video.url, { text, at: Date.now() });
    return [
      '#EXTM3U', '#EXT-X-VERSION:3',
      `#EXT-X-STREAM-INF:BANDWIDTH=${Math.max(l.origBps, (l.rungs[0]?.kbps || 0) * 1000 + 300000)},RESOLUTION=${l.width}x${l.height}`,
      this.proxyUrl(video.url, 'playlist'),
      ...l.streamInfs(null),
    ].join('\n') + '\n';
  }

  async mediaPlaylist(url) {
    const ll = this.liveLists?.get(url);
    if (ll) {
      this.listUse.set(url, Date.now());
      if (!ll.loaded) await this.#refreshLive(ll);
      return rewritePlaylist(ll.text(), url, (u, k, br) => this.proxyUrl(u, k, br));
    }
    const cached = this.playlistText.get(url);
    const ttl = this.live ? 1500 : Infinity;
    let text;
    if (cached && Date.now() - cached.at < ttl) text = cached.text;
    else {
      const r = await upstreamText(this.#real(url), this.#hdr(url));
      text = r.text;
      this.playlistText.set(url, { text, at: Date.now() });
      const list = parseMedia(text, r.finalUrl);
      this.mediaLists.set(url, list);
      this.#register(list, 'other');
    }
    return rewritePlaylist(text, url, (u, k, br) => this.proxyUrl(u, k, br));
  }

  async segment(url, br) {
    const key = segKey(url, br);
    const meta = this.segInfo.get(key) || { t: -1 }; // bilinmeyen (anahtar vb.) korunur
    const ref = this.refused.get(key);
    if (ref && ref.until > Date.now() && !this.cache.map.has(key)) throw ref.err;
    return this.cache.getOrFetch(
      key,
      async () => {
        const r = await upstreamFetch(this.#real(url), this.#hdr(url), { range: br }).catch((e) => {
          if (e.status === 401 || e.status === 403) {
            this.refused.set(key, { until: Date.now() + REFUSE_MS, err: e });
            if (this.refused.size > 500) for (const [k, v] of this.refused) if (v.until < Date.now()) this.refused.delete(k);
          }
          this.noteUpstream(e);
          throw e;
        });
        this.refused.delete(key);
        this.#rate(r.buf.length);
        this.noteUpstream(null);
        const encrypted = this.tracks.some((t) => t.list.encrypted);
        if (encrypted || meta.t < 0) return { buf: r.buf, type: r.type };
        const u = unwrapMedia(r.buf);
        if (u.stripped) {
          this.unwrapped = (this.unwrapped || 0) + 1;
          if (this.unwrapped === 1) {
            const magic = r.buf.subarray(0, 4).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
            this.room.notify('success', 'Kamufle segment çözüldü', `Segmentler "${r.type}" kılığında (başlık "${magic}", ${u.stripped} bayt) — gerçek ${u.kind.toUpperCase()} verisi ayıklandı`);
          }
          return { buf: u.buf, type: u.kind === 'ts' ? 'video/mp2t' : 'video/mp4' };
        }
        return { buf: r.buf, type: r.type };
      },
      meta,
    );
  }

  // ---- MP4 proxy (parçalı önbellek) ----
  #chunkMeta(i) {
    if (!this.duration || !this.size) return { t: 0, dur: 0 };
    const t = ((i * CHUNK) / this.size) * this.duration;
    return { t, dur: (CHUNK / this.size) * this.duration };
  }

  async chunk(i) {
    const start = i * CHUNK;
    const end = Math.min(this.size, start + CHUNK) - 1;
    return this.cache.getOrFetch(
      `${this.url}|chunk${i}`,
      async () => {
        const r = await upstreamFetch(this.url, this.headers, { range: `${start}-${end}` });
        this.#rate(r.buf.length);
        return { buf: r.buf, type: this.type };
      },
      this.#chunkMeta(i),
    );
  }

  async serveFile(req, res) {
    if (!this.rangeOk || !this.size) {
      // Önbelleksiz doğrudan aktarım
      const h = sanitizeHeaders(this.headers);
      if (req.headers.range) h.range = req.headers.range;
      const up = await fetch(this.url, { headers: h });
      res.status(up.status);
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const v = up.headers.get(k);
        if (v) res.setHeader(k, v);
      }
      const { Readable } = await import('node:stream');
      return Readable.fromWeb(up.body).pipe(res);
    }
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    const start = m && m[1] ? Number(m[1]) : 0;
    if (start >= this.size) {
      res.status(416).setHeader('content-range', `bytes */${this.size}`);
      return res.end();
    }
    const i = Math.floor(start / CHUNK);
    const { entry } = await this.chunk(i);
    const chunkStart = i * CHUNK;
    let end = chunkStart + entry.buf.length - 1;
    if (m && m[2]) end = Math.min(end, Number(m[2]));
    const body = entry.buf.subarray(start - chunkStart, end - chunkStart + 1);
    res.status(206);
    res.setHeader('content-type', this.type);
    res.setHeader('accept-ranges', 'bytes');
    res.setHeader('content-range', `bytes ${start}-${end}/${this.size}`);
    res.setHeader('content-length', body.length);
    res.end(body);
    this.room.served += body.length;
  }

  #rate(n) {
    const now = Date.now();
    this.rateWin.push([now, n]);
    while (this.rateWin.length && now - this.rateWin[0][0] > 5000) this.rateWin.shift();
  }

  // ---- Ön-yükleme ----
  startPrefetch() {
    if (this.prefetch.running) return;
    if (this.kind === 'file' && !this.rangeOk) return;
    this.prefetch.running = true;
    this.room.notify('info', 'Ön-yükleme başladı', `Hedef: ${(this.cache.maxBytes / MB).toFixed(0)} MB sunucu tamponu, en yüksek çözünürlükte`);
    this.timer = setInterval(() => this.#tick().catch(() => {}), 1000);
    this.#tick().catch(() => {});
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.prefetch.running = false;
  }

  #plan() {
    // Her parça için sıralı istek listesi: [{key, url, br, meta, est, track}]
    const pos = this.room.position();
    const plans = [];
    if (this.kind === 'hls') {
      const tracks = this.liveLists ? this.#liveTracks() : this.tracks;
      const audioShare = tracks.some((t) => t.name === 'audio') ? 0.12 : 0;
      const nVideo = tracks.filter((t) => t.name !== 'audio').length || 1;
      for (const tr of tracks) {
        const share = tr.name === 'audio' ? audioShare : (1 - audioShare) / nVideo;
        const segs = tr.list.segments;
        let idx = segs.findIndex((s) => s.start + s.duration > pos);
        if (idx < 0) idx = segs.length;
        const items = [];
        if (tr.list.mapUrl) items.push({ key: tr.list.mapUrl, url: tr.list.mapUrl, meta: { t: -1 }, est: 0, init: true });
        for (let i = idx; i < segs.length; i++) {
          const s = segs[i];
          items.push({ key: segKey(s.url, s.br), url: s.url, br: s.br, meta: { t: s.start, dur: s.duration, track: tr.name }, seg: s });
        }
        plans.push({ track: tr.name, share, items, total: segs.length, segs });
      }
    } else {
      const n = Math.ceil(this.size / CHUNK);
      const frac = this.duration ? pos / this.duration : 0;
      const idx = Math.max(0, Math.floor((frac * this.size) / CHUNK) - 1);
      const items = [];
      for (let i = idx; i < n; i++) items.push({ key: `${this.url}|chunk${i}`, chunk: i, meta: this.#chunkMeta(i) });
      plans.push({ track: 'file', share: 1, items, total: n });
    }
    return { pos, plans };
  }

  // Canlıda ileriye indirilecek bir şey yok, en yeni parça gelir gelmez indirilir. Kimsenin izlemediği
  // kaliteyi de indirmek kaynağa giden isteği boşuna katlar; sadece izleyicilerin son 30 sn'de istediği
  // listeler (ve sunucuda küçültülen kalitelerin kaynağı) indirilir. Henüz kimse yoksa en yüksek kalite.
  #liveTracks() {
    const now = Date.now();
    const used = (url) => now - (this.listUse.get(url) || 0) < 30000;
    const video = this.tracks.find((t) => t.name === 'video');
    const out = [];
    if (video && (!this.listUse.size || used(video.url) || now - (this.txUsedAt || 0) < 30000)) out.push(video);
    for (const [url, ll] of this.liveLists) {
      if (url === video?.url || ll.track === 'audio' || !used(url)) continue;
      out.push({ name: 'other', url, list: ll });
    }
    const audio = this.tracks.find((t) => t.name === 'audio');
    if (audio) out.push(audio);
    return out;
  }

  async #tick() {
    if (this.stopped) return;
    if (this.live && this.liveLists) this.#liveTick();
    const { pos, plans } = this.#plan();
    const budget = this.cache.maxBytes * 0.92;
    let totalAheadBytes = 0;
    let aheadSec = Infinity;
    let cachedSegs = 0;
    let totalSegs = 0;
    let allDone = true;
    let budgetFull = false;
    const queue = [];
    for (const p of plans) {
      totalSegs += p.total;
      const trackBudget = budget * p.share;
      let ahead = 0;
      let contiguous = true;
      let contigSec = pos;
      const sizes = [];
      for (const it of p.items) {
        const e = this.cache.map.get(it.key);
        if (e) sizes.push(e.size);
      }
      const avg = sizes.length ? sizes.reduce((a, b) => a + b, 0) / sizes.length : MB;
      let trackDone = true;
      for (const it of p.items) {
        const e = this.cache.map.get(it.key);
        if (e) {
          ahead += e.size;
          if (contiguous && it.meta.dur) contigSec = it.meta.t + it.meta.dur;
          continue;
        }
        if (it.init) {
          if (!this.cache.inflight.has(it.key)) queue.push(it);
          continue;
        }
        contiguous = false;
        trackDone = false;
        if (ahead + avg > trackBudget || !this.cache.canFit(avg, it.meta)) {
          budgetFull = true;
          break;
        }
        if (!this.cache.inflight.has(it.key) && !((this.cooling.get(it.key)?.until || 0) > Date.now()) && !((this.refused.get(it.key)?.until || 0) > Date.now())) queue.push(it);
        ahead += avg; // planlanan
      }
      if (!trackDone) allDone = false;
      if (p.segs) cachedSegs += p.segs.filter((s) => this.cache.map.has(segKey(s.url, s.br))).length;
      else cachedSegs += p.items.filter((it) => this.cache.map.has(it.key)).length;
      totalAheadBytes += p.items.reduce((a, it) => a + (this.cache.map.get(it.key)?.size || 0), 0);
      if (p.track !== 'audio') aheadSec = Math.min(aheadSec, contigSec - pos);
    }
    const pf = this.prefetch;
    pf.aheadSec = Number.isFinite(aheadSec) ? Math.max(0, aheadSec) : 0;
    pf.aheadBytes = totalAheadBytes;
    pf.cachedSegs = cachedSegs;
    pf.totalSegs = totalSegs;
    pf.rateBps = this.rateWin.reduce((a, [, n]) => a + n, 0) / 5;
    pf.position = pos;

    if (this.kind === 'file' && !this.duration) {
      // Süre bilinmeden pozisyon->bayt eşlemesi yapılamaz; yine de baştan yükle
    }

    // Tampon bildirimleri: ara adımlar sadece günlüğe; "doldu" bir kez; sonrasında yalnızca sorun olursa
    const mb = totalAheadBytes / MB;
    const step = Math.floor(mb / 50);
    if (step > pf.lastMilestone) {
      pf.lastMilestone = step;
      this.room.notify('debug', `Tampon: ${mb.toFixed(0)} MB`, `İleride ~${fmtTime(pf.aheadSec)} hazır · ${(pf.rateBps / MB * 8).toFixed(1)} Mbit/s`);
    } else if (step < pf.lastMilestone - 1) pf.lastMilestone = step; // sarma sonrası sıfırla
    budgetFull = budgetFull && queue.length === 0 && this.active === 0;
    if (budgetFull && !pf.fullNotified) {
      pf.fullNotified = true;
      this.room.notify('success', `${(this.cache.maxBytes / MB).toFixed(0)} MB tampon doldu`, `İleride ~${fmtTime(pf.aheadSec)} sunucuda hazır. Bundan sonra yalnızca tampon yetişmezse haber verilecek.`);
    }
    pf.budgetFull = budgetFull;
    this.#watchHealth(pf, budgetFull, allDone);
    if (allDone && !pf.done && !this.live) this.room.notify('success', 'Videonun sonuna kadar önbelleğe alındı', `${fmtTime(pos)} → son`);
    pf.done = allDone && !this.live;

    // Kuyruğu sınırlı eşzamanlılıkla çalıştır
    for (const it of queue) {
      if (this.active >= CONCURRENCY || this.stopped) break;
      this.active++;
      const p = it.chunk !== undefined ? this.chunk(it.chunk) : this.segment(it.url, it.br);
      p.then(({ cached }) => {
        if (!cached) pf.fetched++;
        this.cooling.delete(it.key);
      })
        .catch((e) => {
          pf.failed++;
          // Tekrar denemeyi geciktir; canlıda kaynağın sildiği parça bir daha gelmez
          const c = this.cooling.get(it.key) || { n: 0 };
          c.n++;
          c.until = this.live && (e.status === 404 || e.status === 410) ? Infinity : Date.now() + Math.min(60000, 1000 * 2 ** c.n);
          this.cooling.set(it.key, c);
          pf.lastFailAt = Date.now();
          pf.lastErr = e.message;
          if (this.denied && (e.status === 401 || e.status === 403)) return; // tek uyarı yeterli
          if (Date.now() - (pf.lastErrNotify || 0) > 30000) {
            pf.lastErrNotify = Date.now();
            this.room.notify('error', 'Ön-yükleme hatası', `${e.message} — ${(it.url || this.url).slice(0, 120)}`);
          }
        })
        .finally(() => this.active--);
    }
  }

  // Tampon sağlığı: oynarken ileride az video kaldıysa sebebiyle birlikte uyar
  #watchHealth(pf, budgetFull, allDone) {
    const now = Date.now();
    pf.startedAt ||= now;
    const playing = this.room.state.playing;
    const n = (lvl, t, d) => this.room.notify(lvl, t, d);
    const needBps = this.kind === 'hls' ? this.variants[0]?.bandwidth || 0 : this.size && this.duration ? (this.size * 8) / this.duration : 0;
    const haveBps = pf.rateBps * 8;
    const mbit = (b) => `${(b / 1e6).toFixed(1)} Mbit/s`;
    // Tampon dolu ama çok az süreye yetiyor: önbellek bu video için küçük
    if (budgetFull && !allDone && pf.aheadSec < 60 && !pf.smallWarned && now - pf.startedAt > 5000) {
      pf.smallWarned = true;
      n('warn', 'Tampon bu video için küçük', `${(this.cache.maxBytes / MB).toFixed(0)} MB sadece ~${fmtTime(pf.aheadSec)} ileriye yetiyor (yüksek bitrate). Sunucuda CACHE_MB değerini artırabilirsin.`);
    }
    const lowAt = this.live ? Math.min(30, this.duration - (pf.position || 0) - 3 * (this.tracks[0]?.list.targetDuration || 2)) : 30;
    const low = playing && !allDone && !budgetFull && pf.aheadSec < lowAt && now - pf.startedAt > 20000;
    if (!low) {
      pf.lowSince = 0;
      if (pf.unhealthy && pf.aheadSec > 60) {
        pf.unhealthy = false;
        n('success', 'Tampon toparlandı', `İleride ~${fmtTime(pf.aheadSec)} hazır`);
      }
      return;
    }
    pf.lowSince ||= now;
    if (now - pf.lowSince < 12000 || now - (pf.lastWarnAt || 0) < 60000) return; // atlama sonrası kısa düşüşleri yok say
    pf.lastWarnAt = now;
    pf.unhealthy = true;
    let why;
    if (pf.lastFailAt && now - pf.lastFailAt < 30000) why = `kaynak sunucu hata veriyor (${pf.lastErr || 'bilinmeyen hata'})`;
    else if (needBps && haveBps < needBps * 1.1) why = `indirme ${mbit(haveBps)}, video ${mbit(needBps)} istiyor; kaynak sunucu yavaş`;
    else if (!haveBps) why = 'kaynak sunucudan veri gelmiyor';
    else why = `indirme ${mbit(haveBps)}; kısa süreli yavaşlama olabilir`;
    n('warn', 'Tampon yetişmiyor', `İleride sadece ~${fmtTime(pf.aheadSec)} hazır: ${why}`);
  }

  // ---- Altyazılar ----
  addExternalSubtitle(name, lang, text, origin = 'upload') {
    const cues = anyToCues(text, name);
    if (!cues.length) throw new Error('Altyazı ayrıştırılamadı');
    const s = { id: `x${this.subtitles.length}`, origin, name, lang: lang || guessLang(name), cues, count: cues.length };
    s.vtt = toVtt(cues);
    this.subtitles.push(s);
    return s;
  }

  async #buildAllSubs() {
    for (const s of this.subtitles) if (s.origin === 'hls') this.subtitleVtt(s.id).catch(() => {});
  }

  async subtitleVtt(id) {
    const s = this.subtitles.find((x) => x.id === id);
    if (!s) throw new Error('altyazı yok');
    if (s.vtt) return s.vtt;
    if (!s.building) {
      s.building = (async () => {
        const { text, finalUrl } = await upstreamText(s.url, this.headers);
        let texts;
        if (text.trimStart().startsWith('#EXTM3U')) {
          const list = parseMedia(text, finalUrl);
          texts = new Array(list.segments.length);
          let i = 0;
          const worker = async () => {
            while (i < list.segments.length) {
              const k = i++;
              const r = await upstreamFetch(list.segments[k].url, this.headers);
              texts[k] = r.buf.toString('utf8');
            }
          };
          await Promise.all(Array.from({ length: 6 }, worker));
        } else texts = [text];
        const cues = texts.length === 1 && !texts[0].includes('X-TIMESTAMP-MAP') ? anyToCues(texts[0], s.url) : mergeSegmentedVtt(texts);
        s.cues = cues;
        s.count = cues.length;
        s.vtt = toVtt(cues);
        this.room.notify('success', `Altyazı hazır: ${s.name}`, `${cues.length} satır${s.lang ? `, dil: ${s.lang}` : ''}`);
        this.room.broadcastSource();
        return s.vtt;
      })().catch((e) => {
        s.building = null;
        this.room.notify('error', `Altyazı alınamadı: ${s.name}`, e.message);
        throw e;
      });
    }
    return s.building;
  }
}
