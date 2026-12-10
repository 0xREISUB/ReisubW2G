// Oda: üyeler, senkron oynatma durumu, hazır-bekleme, bildirimler.
import crypto from 'node:crypto';
import { ByteCache } from './cache.js';
import { CaptureSession } from './capture.js';
import { Source } from './source.js';
import { stats as upstreamStats } from './upstream.js';

const CACHE_MB = Number(process.env.CACHE_MB || 400);
const id6 = () => crypto.randomBytes(4).toString('base64url').slice(0, 6);
const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? h + ':' : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export const rooms = new Map();

export function createRoom() {
  let id;
  do id = id6(); while (rooms.has(id));
  const room = new Room(id);
  rooms.set(id, room);
  return room;
}

export class Room {
  constructor(id) {
    this.id = id;
    this.hostToken = crypto.randomBytes(16).toString('hex');
    this.createdAt = Date.now();
    this.members = new Map(); // connId -> member
    this.log = [];
    this.chat = [];
    this.cache = new ByteCache(CACHE_MB * 1024 * 1024, {
      onEvict: () => {},
    });
    this.served = 0;
    this.state = { playing: false, position: 0, updatedAt: Date.now(), phase: 'idle', waitingFor: [], reason: '' };
    this.settings = { waitForAll: true, readySeconds: 8, maxWaitSeconds: 25, pauseOnStall: true };
    this.defaults = { audio: null, sub1: null, sub2: null };
    this.capture = null;
    this.source = null;
    this.tickTimer = setInterval(() => this.#tick(), 500);
    this.statsTimer = setInterval(() => this.broadcastStats(), 1500);
    this.notify('info', 'Oda oluşturuldu', `Kod: ${id} · sunucu tamponu ${CACHE_MB} MB`);
  }

  // ---- yardımcılar ----
  position(now = Date.now()) {
    if (this.source?.live) return this.livePos();
    const s = this.state;
    if (!s.playing) return s.position;
    return s.position + Math.max(0, now - s.updatedAt) / 1000;
  }

  notify(level, title, detail = '') {
    const item = { ts: Date.now(), level, title, detail };
    this.log.push(item);
    if (this.log.length > 500) this.log.shift();
    this.broadcast({ type: 'notify', ...item });
    const tag = { error: 'ERR', warn: 'WRN', success: 'OK ', info: 'INF', debug: 'DBG' }[level] || level;
    console.log(`[${this.id}] ${tag} ${title}${detail ? ' — ' + detail : ''}`);
  }

  broadcast(msg, except) {
    const data = JSON.stringify(msg);
    for (const m of this.members.values()) if (m !== except && m.ws.readyState === 1) m.ws.send(data);
  }

  send(m, msg) {
    if (m.ws.readyState === 1) m.ws.send(JSON.stringify(msg));
  }

  host() {
    return [...this.members.values()].find((m) => m.isHost);
  }

  canAdmin(m) {
    return m.isHost || !this.host();
  }

  memberList() {
    return [...this.members.values()].map((m) => ({ id: m.id, name: m.name, isHost: m.isHost, joinedAt: m.joinedAt, status: m.status }));
  }

  snapshot() {
    return {
      id: this.id,
      state: this.state,
      settings: this.settings,
      defaults: this.defaults,
      members: this.memberList(),
      source: this.source?.summary() || null,
      capture: this.capture?.info() || null,
      log: this.log.slice(-200),
      chat: this.chat.slice(-100),
      serverTime: Date.now(),
    };
  }

  broadcastState() {
    this.broadcast({ type: 'state', state: this.state, serverTime: Date.now() });
  }
  broadcastMembers() {
    this.broadcast({ type: 'members', members: this.memberList() });
  }
  broadcastSource() {
    this.broadcast({ type: 'source', source: this.source?.summary() || null });
  }
  broadcastCapture() {
    this.broadcast({ type: 'capture', capture: this.capture?.info() || null });
  }

  // Canlıda herkes kendi yerinde: sunucu için konum en gerideki izleyici (tampon onu korur,
  // ön-yükleme oradan yayının ucuna kadar doldurur)
  livePos() {
    const now = Date.now();
    const ts = [...this.members.values()].filter((m) => m.status && now - m.status.at < 10000 && Number.isFinite(m.status.currentTime) && m.status.currentTime > 0).map((m) => m.status.currentTime);
    return ts.length ? Math.min(...ts) : this.liveEdgePos();
  }

  liveEdgePos() {
    const src = this.source;
    return Math.max(0, (src?.duration || 0) - (src?.liveDelay || 6));
  }

  // Canlı yayın bitti: kayıt normal video olur, oda en gerideki izleyicinin yerinde durur
  liveEnded(pos) {
    this.state = { playing: false, position: pos, updatedAt: Date.now(), phase: 'paused', waitingFor: [], reason: 'Canlı yayın bitti' };
    this.broadcastSource();
    this.broadcastState();
  }

  broadcastStats() {
    if (!this.members.size) return;
    const pf = this.source?.prefetch;
    this.broadcast({
      type: 'stats',
      serverTime: Date.now(),
      position: this.position(),
      cache: this.cache.stats(),
      prefetch: pf ? { ...pf } : null,
      live: this.source?.live ? { edge: this.source.duration, at: this.liveEdgePos() } : null,
      upstream: { ...upstreamStats },
      served: this.served,
      members: this.memberList(),
    });
  }

  // ---- üyelik ----
  join(ws, { name, clientId, hostToken }) {
    // Aynı istemci yeniden bağlandıysa eskisini at
    for (const [k, m] of this.members) {
      if (m.clientId && m.clientId === clientId) {
        try { m.ws.close(4000, 'yeniden bağlandı'); } catch {}
        this.members.delete(k);
      }
    }
    const m = {
      id: crypto.randomBytes(4).toString('hex'),
      clientId,
      ws,
      name: (name || 'Misafir').slice(0, 24),
      isHost: hostToken === this.hostToken,
      joinedAt: Date.now(),
      status: null,
    };
    this.members.set(m.id, m);
    this.send(m, { type: 'welcome', you: { id: m.id, name: m.name, isHost: m.isHost }, room: this.snapshot() });
    this.notify('info', `${m.name} katıldı`, m.isHost ? 'Oda kurucusu' : `${this.members.size} kişi`);
    this.broadcastMembers();
    if (this.state.phase === 'playing' && this.settings.waitForAll) {
      // Yeni gelen yakalasın diye kısa hazırlık
      this.notify('info', 'Yeni üye için kısa senkron', `${m.name} arabelleğe alıyor`);
    }
    return m;
  }

  leave(m) {
    if (!this.members.has(m.id)) return;
    this.members.delete(m.id);
    this.notify('info', `${m.name} ayrıldı`, `${this.members.size} kişi kaldı`);
    this.broadcastMembers();
  }

  // ---- oynatma kontrolü ----
  requestPlay(by, reason = '') {
    if (!this.source) return this.notify('warn', 'Önce bir video yükle', '');
    if (this.source.live) return; // canlıda herkes kendi oynatıcısını yönetir
    const s = this.state;
    s.position = this.position();
    if (this.settings.waitForAll && this.members.size > 0) {
      s.playing = false;
      s.phase = 'preparing';
      s.prepareStart = Date.now();
      s.updatedAt = Date.now();
      s.reason = reason || `${by?.name || 'Sistem'} başlattı`;
      s.waitingFor = [...this.members.values()].map((x) => x.name);
      this.notify('info', 'Herkesin hazır olması bekleniyor', `${s.reason} · hedef: herkes ${this.settings.readySeconds} sn ileriyi arabelleğe alsın (en fazla ${this.settings.maxWaitSeconds} sn)`);
      this.broadcastState();
      this.#checkReady();
    } else {
      this.#startNow(`${by?.name || 'Sistem'} başlattı`);
    }
  }

  #startNow(why) {
    const s = this.state;
    s.playing = true;
    s.phase = 'playing';
    s.updatedAt = Date.now() + 700; // herkes aynı anda başlasın
    s.waitingFor = [];
    s.reason = why;
    this.source?.startPrefetch();
    this.notify('success', '▶ Oynatılıyor', `${why} · ${fmt(s.position)}`);
    this.broadcastState();
  }

  pause(by, why) {
    if (this.source?.live) return;
    const s = this.state;
    s.position = this.position();
    s.playing = false;
    s.phase = 'paused';
    s.updatedAt = Date.now();
    s.waitingFor = [];
    s.reason = why || `${by?.name || 'Sistem'} durdurdu`;
    this.notify('info', '⏸ Durduruldu', `${s.reason} · ${fmt(s.position)}`);
    this.broadcastState();
  }

  seek(by, pos) {
    if (this.source?.live) return;
    const s = this.state;
    pos = Math.max(0, Number(pos) || 0);
    const wasActive = s.playing || s.phase === 'preparing';
    s.position = pos;
    s.updatedAt = Date.now();
    this.notify('info', '⏩ Atlandı', `${by?.name || '?'} → ${fmt(pos)}`);
    if (wasActive) {
      s.playing = false;
      this.requestPlay(by, `${by?.name} atladı`);
    } else {
      this.broadcastState();
    }
  }

  #memberReady(m) {
    const st = m.status;
    if (!st || Date.now() - st.at > 4000) return false;
    if (Math.abs((st.currentTime || 0) - this.state.position) > 2) return false;
    if (st.ended || st.bufferedToEnd) return true;
    return (st.bufferedAhead || 0) >= this.settings.readySeconds;
  }

  #checkReady() {
    const s = this.state;
    if (s.phase !== 'preparing') return;
    const notReady = [...this.members.values()].filter((m) => !this.#memberReady(m));
    const names = notReady.map((m) => m.name);
    if (names.join() !== s.waitingFor.join()) {
      s.waitingFor = names;
      this.broadcastState();
    }
    if (!notReady.length) return this.#startNow('Herkes hazır');
    if (Date.now() - s.prepareStart > this.settings.maxWaitSeconds * 1000) {
      this.notify('warn', 'Bekleme zaman aşımı', `${names.join(', ')} beklenmeden başlatıldı`);
      this.#startNow('Zaman aşımı');
    }
  }

  #tick() {
    this.#checkReady();
    // Takılan üye varsa herkesi durdur ve bekle
    const s = this.state;
    if (s.phase === 'playing' && !this.source?.live && this.settings.waitForAll && this.settings.pauseOnStall && Date.now() - s.updatedAt > 4000) {
      const stalled = [...this.members.values()].filter((m) => m.status && Date.now() - m.status.at < 3000 && m.status.stalledMs > 1500);
      if (stalled.length) {
        const names = stalled.map((m) => m.name).join(', ');
        this.notify('warn', 'Arabellek bitti, herkes bekliyor', `${names} takıldı`);
        s.position = this.position();
        s.playing = false;
        this.requestPlay(null, `${names} arabelleğe alıyor`);
      }
    }
    // Süre ve sona gelme
    if (this.source && s.playing && this.source.duration && this.position() >= this.source.duration - 0.2 && !this.source.live) {
      s.position = this.source.duration;
      s.playing = false;
      s.phase = 'ended';
      s.updatedAt = Date.now();
      this.notify('info', 'Video bitti', '');
      this.broadcastState();
    }
  }

  status(m, st) {
    const prev = m.status;
    m.status = { ...st, at: Date.now() };
    if (this.source && !this.source.duration && st.duration && Number.isFinite(st.duration)) {
      this.source.duration = st.duration;
      this.notify('info', 'Video süresi öğrenildi', fmt(st.duration));
      this.broadcastSource();
    }
    if (prev && prev.level !== st.level && st.level) {
      this.notify('debug', `${m.name}: çözünürlük ${st.level}`, st.autoLevel ? 'otomatik' : 'elle seçildi');
    }
    if (st.error && st.error !== prev?.error) this.notify('error', `${m.name}: oynatıcı hatası`, st.error);
    if (this.state.phase === 'preparing') this.#checkReady();
  }

  // ---- kaynak ----
  async load(by, url) {
    try {
      new URL(url);
    } catch {
      return this.notify('error', 'Geçersiz bağlantı', url);
    }
    await this.capture?.close('yeni bağlantı');
    this.notify('info', 'Kaynak yakalama başladı', `${by?.name || ''} → ${url}`);
    const cap = this.#newCapture(url);
    this.broadcastCapture();
    cap.start().catch((e) => this.notify('error', 'Yakalama başarısız', e.message.split('\n')[0]));
  }

  #newCapture(url) {
    const cap = new CaptureSession(url, (l, t, d) => this.notify(l, t, d));
    this.capture = cap;
    cap.on('update', () => this.broadcastCapture());
    cap.on('frame', (data) => this.broadcast({ type: 'frame', data }));
    cap.on('select', (c, auto) => this.useCandidate(c, auto));
    cap.on('subtitle', (sub) => {
      if (this.source && this.capture === cap) {
        try {
          const s = this.source.addExternalSubtitle(sub.name, sub.lang, sub.text, 'site');
          this.notify('info', 'Altyazı odaya eklendi', s.name);
          this.broadcastSource();
        } catch {}
      }
    });
    return cap;
  }

  // w2g eklentisi: kullanıcı sayfayı kendi Chrome'unda açtı, bulunan medya linkleri buraya geldi
  async loadFromExtension(payload) {
    await this.capture?.close('eklentiden yeni kaynak');
    let page = String(payload.pageUrl || '');
    try { new URL(page); } catch { page = 'eklenti'; }
    const cap = this.#newCapture(page);
    this.broadcastCapture();
    cap.ingest(payload).catch((e) => this.notify('error', 'Eklenti kaynağı işlenemedi', e.message.split('\n')[0]));
  }

  async useCandidate(c, auto) {
    this.notify('info', auto ? 'Kaynak otomatik seçildi' : 'Kaynak elle seçildi', `${c.kind.toUpperCase()} ${c.url.slice(0, 140)}`);
    this.source?.stop();
    this.cache.clear();
    const src = new Source(this, c, this.capture?.subtitles || []);
    try {
      await src.init();
    } catch (e) {
      this.notify('error', 'Kaynak hazırlanamadı', e.message);
      return;
    }
    this.source = src;
    this.state = src.live
      ? { playing: true, position: 0, updatedAt: Date.now(), phase: 'live', waitingFor: [], reason: 'Canlı yayın' }
      : { playing: false, position: 0, updatedAt: Date.now(), phase: 'paused', waitingFor: [], reason: 'Yeni video' };
    // Oda varsayılanları: siteninkiler
    const defAudio = src.audios.find((a) => a.default) || src.audios[0];
    const trSub = src.subtitles.find((s) => s.lang?.startsWith('tr'));
    const defSub = src.subtitles.find((s) => s.default && !s.forced);
    this.defaults = {
      audio: defAudio ? { name: defAudio.name, lang: defAudio.lang } : null,
      sub1: (defAudio?.lang?.startsWith('tr') ? null : (trSub || defSub)?.id) || null,
      sub2: null,
    };
    this.broadcastSource();
    this.broadcast({ type: 'defaults', defaults: this.defaults });
    this.broadcastState();
    this.notify('success', 'Video hazır', `${[src.summary().best, src.audios.length && `${src.audios.length} ses`, src.subtitles.length && `${src.subtitles.length} altyazı`].filter(Boolean).join(' · ')} — ${src.live ? 'canlı yayın herkeste kendiliğinden başlar' : '▶ ile herkes birlikte başlar'}`);
    src.startPrefetch();
  }

  setDefaults(m, d) {
    this.defaults = { ...this.defaults, ...d };
    const src = this.source;
    const sn = (id) => src?.subtitles.find((s) => s.id === id)?.name || 'kapalı';
    this.notify('info', 'Oda varsayılanları güncellendi', `${m.name}: ses ${this.defaults.audio?.name || '-'}, altyazı ${sn(this.defaults.sub1)}${this.defaults.sub2 ? ' + ' + sn(this.defaults.sub2) : ''}`);
    this.broadcast({ type: 'defaults', defaults: this.defaults });
    // Prefetch'i yeni varsayılan sese göre güncelle
    if (src && d.audio) {
      const a = src.audios.find((x) => x.name === d.audio.name && x.lang === d.audio.lang);
      if (a?.url) src.switchAudio?.(a.url);
    }
  }

  destroy() {
    clearInterval(this.tickTimer);
    clearInterval(this.statsTimer);
    this.source?.stop();
    this.capture?.close('oda kapandı');
    this.cache.clear();
    rooms.delete(this.id);
  }
}
