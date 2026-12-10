// Tek çözünürlük veren kaynaklar için alt kaliteler: istenen segment ffmpeg ile küçültülür.
// Zaman damgaları korunur (-copyts), böylece hls.js orijinal ile küçültülmüş varyantlar arasında
// sorunsuz geçer. Dönüştürme yalnızca biri o kaliteyi istediğinde yapılır ve önbelleğe girer.
import { spawn } from 'node:child_process';

const STEPS = [1440, 1080, 720, 480, 360, 144];
const RATE_K = { 1440: 9000, 1080: 5000, 720: 2800, 480: 1400, 360: 800, 144: 200 };
const MAX_JOBS = Math.max(1, Number(process.env.TRANSCODE_JOBS || 2));
const AHEAD = 3; // istenen segmentten sonra hazırlanacak segment sayısı

// ffmpeg'i düşük öncelikle çalıştırır; stdin'e veri verir, stdout'u döndürür
function run(cmd, args, input, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const p = spawn('nice', ['-n', '10', cmd, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${cmd} çıktı kodu ${code}: ${err.trim().split('\n').slice(-2).join(' ') || 'zaman aşımı'}`));
    });
    p.stdin.on('error', () => {}); // ffmpeg girdiyi erken kapatırsa
    p.stdin.end(input);
  });
}

let ffmpegOk = null;
export async function hasFfmpeg() {
  if (ffmpegOk === null) ffmpegOk = await run('ffmpeg', ['-hide_banner', '-version'], Buffer.alloc(0), 10000).then(() => true, () => false);
  return ffmpegOk;
}

async function probe(buf) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height', '-of', 'json', 'pipe:0'], buf, 20000);
  const streams = JSON.parse(out.toString()).streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && s.width && s.height);
  return v ? { width: v.width, height: v.height, codec: v.codec_name } : null;
}

// Basit iki öncelikli kuyruk: oynatıcının beklediği segment, ileriye hazırlıktan önce gelir.
// Arka planda bekleyen bir parça oynatıcı tarafından istenirse öne alınır.
let running = 0;
const queues = { high: [], low: [] };
const MAX_LOW = 12;
function schedule(key, job, high) {
  return new Promise((resolve, reject) => {
    const q = high ? queues.high : queues.low;
    q.push({ key, job, resolve, reject });
    if (queues.low.length > MAX_LOW) queues.low.shift().reject(new Error('Hazırlık sırasından düştü'));
    pump();
  });
}
function promote(key) {
  const i = queues.low.findIndex((x) => x.key === key);
  if (i >= 0) queues.high.push(...queues.low.splice(i, 1));
}
function pump() {
  while (running < MAX_JOBS) {
    const next = queues.high.shift() || queues.low.shift();
    if (!next) return;
    running++;
    next.job().then(next.resolve, next.reject).finally(() => { running--; pump(); });
  }
}

export class Ladder {
  constructor(src, info, origBps, below = Infinity) {
    this.src = src;
    this.width = info.width;
    this.height = info.height;
    this.codec = info.codec;
    this.origBps = origBps;
    const origK = origBps / 1000;
    this.rungs = STEPS.filter((h) => h < Math.min(info.height, below) * 0.93).map((h) => ({
      height: h,
      width: Math.round((info.width * h) / info.height / 2) * 2,
      kbps: Math.max(120, Math.round(Math.min(RATE_K[h], origK * Math.pow(h / info.height, 1.5)))),
    }));
    this.failures = 0;
  }

  // Kaynak uygunsa ilk segmenti inceleyip merdiveni kurar; uygun değilse null.
  // Canlıda kaynak birden çok kalite verse de en düşüğünün altına (144p'ye kadar) iner: bağlantısı
  // yetişmeyen izleyici yayından geri düşmesin.
  static async create(src) {
    if (src.kind !== 'hls') return null;
    const minH = Math.min(...src.variants.map((v) => v.height || Infinity));
    if (src.variants.length !== 1 && !(src.live && minH > 200)) return null;
    const tr = src.tracks.find((t) => t.name === 'video');
    const list = tr?.list;
    if (!list || list.encrypted || !list.segments.length) return null;
    if (!(await hasFfmpeg())) {
      src.room.notify('debug', 'Alt kaliteler üretilemiyor', 'Sunucuda ffmpeg yok');
      return null;
    }
    const seg = list.segments[Math.min(1, list.segments.length - 1)];
    const buf = await Ladder.input(src, list, seg);
    const info = await probe(buf);
    if (!info || info.height < 300) return null;
    const bps = Math.round((buf.length * 8) / Math.max(1, seg.duration));
    const l = new Ladder(src, info, bps, src.variants.length > 1 ? minH : Infinity);
    return l.rungs.length ? l : null;
  }

  static async input(src, list, seg) {
    const { entry } = await src.segment(seg.url, seg.br);
    if (!list.mapUrl) return entry.buf;
    const init = await src.segment(list.mapUrl, null);
    return Buffer.concat([init.entry.buf, entry.buf]);
  }

  get list() {
    return this.src.tracks.find((t) => t.name === 'video')?.list;
  }

  rung(h) {
    return this.rungs.find((r) => r.height === Number(h));
  }

  // Master playlist'e eklenecek satırlar
  streamInfs(audioGroup) {
    return this.rungs.flatMap((r) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${r.kbps * 1000 + 130000},RESOLUTION=${r.width}x${r.height}${audioGroup ? `,AUDIO="${audioGroup}"` : ''}`,
      `/hls/${this.src.room.id}/tx.m3u8?h=${r.height}`,
    ]);
  }

  mediaPlaylist(h) {
    const list = this.list;
    if (!list || !this.rung(h)) throw new Error('Böyle bir kalite yok');
    const td = Math.ceil(Math.max(list.targetDuration || 0, ...list.segments.map((s) => s.duration)));
    // Canlı liste yalnızca sona eklenir; sıra numaraları orijinal kaliteyle aynı kalır
    const live = !list.endList;
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${td}`, `#EXT-X-MEDIA-SEQUENCE:${list.firstSeq || 0}`, `#EXT-X-PLAYLIST-TYPE:${live ? 'EVENT' : 'VOD'}`];
    list.segments.forEach((s, i) => lines.push(...(s.disc ? ['#EXT-X-DISCONTINUITY'] : []), `#EXTINF:${s.duration.toFixed(3)},`, `/hls/${this.src.room.id}/tx?h=${h}&i=${i}`));
    if (!live) lines.push('#EXT-X-ENDLIST');
    return lines.join('\n') + '\n';
  }

  // Küçültülmüş segment; ardından sonraki birkaç segmenti arka planda hazırlar
  async segment(h, i) {
    const r = this.rung(h);
    const list = this.list;
    const seg = list?.segments[i];
    if (!r || !seg) throw new Error('Segment yok');
    this.src.txUsedAt = Date.now();
    const res = await this.#get(r, list, i, true);
    for (let k = 1; k <= AHEAD; k++) if (list.segments[i + k]) this.#get(r, list, i + k, false).catch(() => {});
    return res;
  }

  #get(r, list, i, high) {
    const seg = list.segments[i];
    const key = `tx${r.height}|${seg.url}|${seg.br || ''}`;
    if (high) promote(key);
    return this.src.cache.getOrFetch(
      key,
      () => schedule(key, async () => {
        if (this.src.stopped) throw new Error('Kaynak değişti');
        const input = await Ladder.input(this.src, list, seg);
        const t0 = Date.now();
        const buf = await this.#encode(r, input).catch((e) => {
          this.failures++;
          if (this.failures === 1 || this.failures % 20 === 0) this.src.room.notify('error', `${r.height}p hazırlanamadı`, e.message.slice(0, 200));
          throw e;
        });
        const secs = (Date.now() - t0) / 1000;
        if (high && secs > seg.duration) this.#slow(r, secs, seg.duration);
        return { buf, type: 'video/mp2t' };
      }, high),
      { t: seg.start, dur: seg.duration, track: `tx${r.height}` },
    );
  }

  #slow(r, secs, dur) {
    const now = Date.now();
    if (this.lastSlow && now - this.lastSlow < 120000) return;
    this.lastSlow = now;
    this.src.room.notify('warn', `${r.height}p yavaş hazırlanıyor`, `${dur.toFixed(1)} sn'lik parça ${secs.toFixed(1)} sn sürdü; sunucu işlemcisi yetişmiyor olabilir, takılma olursa başka kalite seç`);
  }

  #encode(r, input) {
    const k = r.kbps;
    return run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-copyts', '-i', 'pipe:0',
      '-map', '0:v:0', '-map', '0:a?',
      '-vf', `scale=-2:${r.height}:flags=bicubic`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-crf', '23',
      '-maxrate', `${k}k`, '-bufsize', `${k * 2}k`, '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-threads', '2',
      '-c:a', 'copy', '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts', 'pipe:1',
    ], input);
  }
}
