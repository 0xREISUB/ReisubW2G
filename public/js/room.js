/* global Hls, W2GSubs */
(() => {
  const $ = (id) => document.getElementById(id);
  const roomId = location.pathname.split('/').pop();
  const hostToken = localStorage.getItem('w2g-host-' + roomId) || '';
  let clientId = sessionStorage.getItem('w2g-cid');
  if (!clientId) sessionStorage.setItem('w2g-cid', (clientId = Math.random().toString(36).slice(2)));
  let myName = localStorage.getItem('w2g-name');
  if (!myName) {
    myName = (prompt(I18N.T('Odada görünecek adın?')) || I18N.T('Misafir')).trim().slice(0, 24) || I18N.T('Misafir');
    localStorage.setItem('w2g-name', myName);
  }
  const prefKey = (k) => `w2g-${roomId}-${k}`;
  const prefs = {
    followHost: localStorage.getItem(prefKey('follow')) !== '0',
    audio: JSON.parse(localStorage.getItem(prefKey('audio')) || 'null'),
    sub1: localStorage.getItem(prefKey('sub1')) || null,
    sub2: localStorage.getItem(prefKey('sub2')) || null,
    quality: localStorage.getItem('w2g-quality') || 'auto',
    subOffset: 0,
    subSize: Number(localStorage.getItem('w2g-subsize') || 26),
    toasts: localStorage.getItem('w2g-toasts2') || 'important',
    desktop: localStorage.getItem('w2g-desktop') === '1',
    clientBuf: Number(localStorage.getItem('w2g-clientbuf') || 120),
    // Perde ışığı gücü 0-100 (0 = kapalı); eski aç/kapa ayarı kapalıysa 0 olarak taşınır
    ambient: Number(localStorage.getItem('w2g-ambient2') ?? (localStorage.getItem('w2g-ambient') === '0' ? 0 : 70)),
  };
  const savePrefs = () => {
    localStorage.setItem(prefKey('follow'), prefs.followHost ? '1' : '0');
    localStorage.setItem(prefKey('audio'), JSON.stringify(prefs.audio));
    prefs.sub1 ? localStorage.setItem(prefKey('sub1'), prefs.sub1) : localStorage.removeItem(prefKey('sub1'));
    prefs.sub2 ? localStorage.setItem(prefKey('sub2'), prefs.sub2) : localStorage.removeItem(prefKey('sub2'));
    localStorage.setItem('w2g-quality', prefs.quality);
    localStorage.setItem('w2g-subsize', prefs.subSize);
    localStorage.setItem('w2g-toasts2', prefs.toasts);
    localStorage.setItem('w2g-desktop', prefs.desktop ? '1' : '0');
    localStorage.setItem('w2g-clientbuf', prefs.clientBuf);
    localStorage.setItem('w2g-ambient2', String(prefs.ambient));
  };

  const video = $('video');
  let ws = null;
  let me = null;
  let room = { state: { playing: false, position: 0, updatedAt: 0, phase: 'idle', waitingFor: [] }, settings: {}, defaults: {}, members: [], source: null, capture: null };
  let stats = null;
  let hls = null;
  let loadedPlayUrl = null;
  // Oynatma adresi odaya bağlı; kaynak değişince sid değişir ve oynatıcı yeniden yüklenir
  const playKey = (src) => `${src.playUrl}#${src.sid || ''}`;
  const clock = { offset: 0, rtt: 0, samples: [] };
  let stalledSince = null;
  // Canlı yayında kişisel oynatma durumu (aşağıda liveLoop)
  const liveG = { follow: true, paused: false, capH: null, lastStep: 0, okSince: 0, lagSince: 0, minAuto: 0 };
  let lastError = '';
  let autoplayBlocked = false;
  const subCache = new Map();
  const subCues = { sub1: null, sub2: null };

  const fmt = (s) => {
    if (!Number.isFinite(s)) return '0:00';
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return `${h ? h + ':' : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  const mb = (b) => `${(b / 1048576).toFixed(b > 1e9 ? 0 : 1)} MB`;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const serverNow = () => Date.now() + clock.offset;
  const isAdmin = () => me?.isHost || !room.members.some((m) => m.isHost);
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  // Kişi rengi: isimden türetilen ton, herkes aynı kişiyi aynı renkte görür.
  // Doygunluk ve açıklık sabit: hiçbir zaman beyaz, siyah ya da gri olmaz, videonun üstünde de seçilir.
  const colorCache = new Map();
  const colorFor = (name) => {
    const key = String(name || '?');
    if (!colorCache.has(key)) {
      let h = 2166136261;
      for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
      const hue = Math.round(((h >>> 0) * 0.618033988749895 * 360) % 360);
      colorCache.set(key, `hsl(${hue} 88% 66%)`);
    }
    return colorCache.get(key);
  };
  const avatar = (name, cls = '') => `<span class="av ${cls}" style="background:${colorFor(name)}">${esc((name || '?')[0].toUpperCase())}</span>`;

  // ------------------------------------------------------------------ modallar
  const openModal = (id) => { const d = $(id); if (!d.open) d.showModal(); };
  const closeModal = (id) => { const d = $(id); if (d.open) d.close(); };
  document.querySelectorAll('dialog.modal').forEach((d) => {
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) d.close();
      else if (e.target === d) d.close(); // arka plana tıklama
    });
  });
  const openAdd = () => {
    openModal('addModal');
    renderCapture();
    if (!room.capture || room.capture.status === 'closed') setTimeout(() => $('urlInput').focus(), 50);
  };
  $('openAdd').onclick = openAdd;
  $('emptyAdd').onclick = openAdd;
  $('capChip').onclick = openAdd;
  $('openStats').onclick = () => { openModal('statsModal'); renderStats(); };
  $('openSettings').onclick = () => { renderSettings(); openModal('settingsModal'); };

  // ------------------------------------------------------------------ bildirimler
  const IMPORTANT = new Set(['success', 'warn', 'error']);
  let unreadLog = 0, unreadChat = 0;
  function toast(level, title, detail, raw = false) {
    if (prefs.toasts === 'none') return;
    if (level === 'debug') return;
    if (prefs.toasts === 'important' && !IMPORTANT.has(level)) return;
    const el = document.createElement('div');
    el.className = `toast lv-${level}`;
    if (raw) el.setAttribute('translate', 'no'); // sohbet mesajı: kullanıcı yazısı çevrilmez
    el.innerHTML = `<div><div>${esc(title)}</div>${detail ? `<div class="d">${esc(detail)}</div>` : ''}</div>`;
    const box = $('toasts');
    box.prepend(el);
    while (box.children.length > 4) box.lastChild.remove();
    const life = level === 'error' ? 9000 : level === 'warn' ? 7000 : 4500;
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, life);
    el.onclick = () => el.remove();
    if (prefs.desktop && document.hidden && IMPORTANT.has(level) && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`ReisubW2G: ${raw ? title : I18N.T(title)}`, { body: (raw ? detail : I18N.T(detail || '')) || '', tag: 'w2g' }); } catch {}
    }
  }
  // Sohbette gösterilecek oda olayları
  const SYS_RE = /^(▶ Oynatılıyor|⏸ Durduruldu|⏩ Atlandı|Video hazır|Oda varsayılanları güncellendi)|katıldı$|ayrıldı$/;
  function addLog(item, silent) {
    const el = document.createElement('div');
    el.className = `item lv-${item.level}`;
    el.dataset.level = item.level;
    el.innerHTML = `<div><b>${esc(item.title)}</b><span class="t">${new Date(item.ts).toLocaleTimeString(I18N.locale)}</span>${item.detail ? `<div class="d">${esc(item.detail)}</div>` : ''}</div>`;
    if (item.level === 'debug' && !$('showDebug').checked) el.classList.add('hidden');
    const list = $('logList');
    list.prepend(el);
    while (list.children.length > 400) list.lastChild.remove();
    if (SYS_RE.test(item.title)) addSys(item, silent);
    if (!silent) {
      toast(item.level, item.title, item.detail);
      if (currentTab !== 'log' && item.level !== 'debug' && !SYS_RE.test(item.title)) {
        unreadLog++;
        $('logCnt').textContent = unreadLog;
        $('logCnt').classList.remove('hidden');
      }
    }
  }
  const localNotify = (level, title, detail) => addLog({ ts: Date.now(), level, title, detail });
  const reportEvent = (level, title, detail) => send({ type: 'client-event', level, title, detail });

  // ------------------------------------------------------------------ websocket
  function send(msg) {
    if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
  }
  let reconnectDelay = 500;
  let roomGone = false;
  function setConn(state) {
    $('connDot').className = `dot ${state === 'on' ? 'on' : state === 'off' ? 'off' : ''}`;
    $('connText').textContent = state === 'on' ? (clock.rtt ? `${clock.rtt} ms` : 'Bağlı') : state === 'off' ? 'Bağlantı koptu' : 'Bağlanıyor';
  }
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => {
      reconnectDelay = 500;
      setConn('on');
      send({ type: 'hello', roomId, name: myName, clientId, hostToken });
      send({ type: 'ping', t: Date.now() });
    };
    ws.onclose = () => {
      if (roomGone) return;
      setConn('off');
      setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 8000);
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  }
  setInterval(() => send({ type: 'ping', t: Date.now() }), 4000);

  function onMessage(msg) {
    switch (msg.type) {
      case 'welcome': {
        me = msg.you;
        const r = msg.room;
        room = { ...room, ...r };
        $('logList').innerHTML = '';
        $('chatList').innerHTML = '';
        lastChatAuthor = null;
        // Sohbet ve oda olaylarını zaman sırasıyla birleştir
        const items = [...r.log.map((x) => ({ ...x, _k: 'log' })), ...r.chat.map((x) => ({ ...x, _k: 'chat' }))].sort((a, b) => a.ts - b.ts);
        items.forEach((it) => (it._k === 'log' ? addLog(it, true) : addChat(it, true)));
        renderChatEmpty();
        renderRole();
        renderSettings();
        renderMembers();
        renderCapture();
        applySource();
        renderState();
        break;
      }
      case 'pong': {
        const now = Date.now();
        const rtt = now - msg.t;
        clock.samples.push({ rtt, offset: msg.ts + rtt / 2 - now });
        if (clock.samples.length > 10) clock.samples.shift();
        clock.offset = [...clock.samples].sort((a, b) => a.rtt - b.rtt)[0].offset;
        clock.rtt = rtt;
        setConn('on');
        break;
      }
      case 'state':
        room.state = msg.state;
        renderState();
        break;
      case 'members':
        room.members = msg.members;
        renderMembers();
        renderRole();
        break;
      case 'source': {
        const wasNew = msg.source && playKey(msg.source) !== loadedPlayUrl;
        room.source = msg.source;
        applySource();
        if (wasNew && $('addModal').open) setTimeout(() => closeModal('addModal'), 1200);
        break;
      }
      case 'defaults':
        room.defaults = msg.defaults;
        applyTrackPrefs();
        renderAvMenu();
        if (!me?.isHost && prefs.followHost) localNotify('info', 'Oda ses/altyazı ayarları uygulandı', describeDefaults());
        break;
      case 'settings':
        room.settings = msg.settings;
        renderSettings();
        break;
      case 'capture':
        room.capture = msg.capture;
        renderCapture();
        break;
      case 'frame':
        $('shotImg').src = 'data:image/jpeg;base64,' + msg.data;
        $('shotPh').classList.add('hidden');
        break;
      case 'notify':
        addLog(msg);
        break;
      case 'stats':
        stats = msg;
        // Canlı yayında süre büyür: sunucunun biriktirdiği kadar
        if (msg.live && room.source?.live) room.source.duration = msg.live.edge;
        room.members = msg.members;
        renderMembers();
        renderStats();
        renderNowbar();
        break;
      case 'chat':
        addChat(msg);
        break;
      case 'error':
        // Oda yok (kapanmış ya da sunucu yeniden başlamış): yeniden bağlanmayı bırak, ana sayfaya dön
        roomGone = true;
        location.replace(`/?yok=${encodeURIComponent(roomId)}`);
        break;
    }
  }

  // ------------------------------------------------------------------ üst çubuk / rol
  $('roomCode').textContent = roomId;
  $('copyLink').onclick = async () => {
    // Sunucu şifreliyse davet bağlantısı anahtarı da taşır; gelen kişi doğrudan girer
    let link = `${location.origin}/r/${roomId}`;
    try {
      const { key } = await fetch('/api/invite').then((r) => r.json());
      if (key) link += `?key=${encodeURIComponent(key)}`;
    } catch {}
    try {
      await navigator.clipboard.writeText(link);
      localNotify('success', 'Davet bağlantısı kopyalandı', 'Bağlantıyı alan herkes şifresiz odaya girebilir');
    } catch {
      prompt(I18N.T('Davet bağlantısı (kopyala)'), link);
    }
  };
  $('extLink').onclick = async () => {
    // Eklenti bu odaya kurucu yetkisiyle video ekleyebilsin: anahtar + kurucu jetonu
    const u = new URL(`${location.origin}/r/${roomId}`);
    try {
      const { key } = await fetch('/api/invite').then((r) => r.json());
      if (key) u.searchParams.set('key', key);
    } catch {}
    if (hostToken) u.searchParams.set('ht', hostToken);
    try {
      await navigator.clipboard.writeText(u.href);
      localNotify('success', 'Eklenti bağlantısı kopyalandı', 'Eklenti penceresine yapıştır');
    } catch {
      prompt(I18N.T('Eklenti bağlantısı (kopyala)'), u.href);
    }
  };
  function renderRole() {
    const admin = isAdmin();
    $('urlInput').disabled = !admin;
    $('loadBtn').disabled = !admin;
    $('pasteBtn').disabled = !admin;
    $('extBox').classList.toggle('hidden', !admin);
    $('adminHint').textContent = admin
      ? 'Sayfayı arka planda açıp videoyu bulacağız. Reklam ya da oynat düğmesi gerekirse aşağıdaki görüntüye tıklayabilirsin.'
      : 'Video yalnızca oda kurucusu tarafından eklenebilir. Arama sürerken ilerlemeyi buradan izleyebilirsin.';
    $('followHost').closest('label').classList.toggle('hidden', !!me?.isHost);
    $('followNote').textContent = me?.isHost
      ? 'Burada seçtiğin ses ve altyazı odanın varsayılanı olur. Çözünürlük herkese özeldir.'
      : 'Açıkken kurucunun ses ve altyazı seçimi sana da uygulanır. Kendin seçersen kapanır.';
    for (const id of ['setWait', 'setReady', 'setMaxWait', 'setStall']) $(id).disabled = !admin;
    $('roomSettingsHint').textContent = admin ? '' : 'yalnızca kurucu değiştirebilir';
  }

  // ------------------------------------------------------------------ video ekleme / yakalama
  $('urlForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = $('urlInput').value.trim();
    if (!url) return $('urlInput').focus();
    if (!/^https?:\/\//i.test(url)) return localNotify('warn', 'Bağlantı http:// ya da https:// ile başlamalı', url);
    send({ type: 'load', url });
  });
  $('pasteBtn').onclick = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) $('urlInput').value = t.trim();
      $('urlInput').focus();
    } catch {
      $('urlInput').focus();
      localNotify('info', 'Panoya erişilemedi', 'Kutuya tıklayıp Ctrl+V ile yapıştırabilirsin');
    }
  };

  const CAP_STATUS = {
    starting: 'Başlıyor', launching: 'Tarayıcı açılıyor', loading: 'Sayfa yükleniyor', searching: 'Video aranıyor',
    analyzing: 'İnceleniyor', selected: 'Video bulundu', closed: 'Tarayıcı kapalı',
  };
  function renderCapture() {
    const c = room.capture;
    const active = c && c.status !== 'closed' && c.status !== 'selected';
    $('capChip').classList.toggle('hidden', !active);
    if (active) $('capChipText').textContent = CAP_STATUS[c.status] || c.status;
    $('captureCard').classList.toggle('hidden', !c);
    if (!c) return;
    const st = $('capStatus');
    st.textContent = CAP_STATUS[c.status] || c.status;
    st.className = `status ${c.status === 'selected' ? 'done' : c.status === 'closed' ? 'off' : ''}`;
    const MODE = { xvfb: 'gerçek pencere, sanal ekran', headful: 'görünür pencere', headless: 'başsız', extension: 'eklenti ile' };
    $('captureCard').classList.toggle('remote', c.mode === 'extension');
    $('capTitle').textContent = [c.title || hostOf(c.url), c.browser && `${I18N.T(c.browser)} (${I18N.T(MODE[c.mode] || '')})`].filter(Boolean).join(' · ');
    const off = !isAdmin() || c.status === 'closed';
    $('capTools').querySelectorAll('button, input').forEach((b) => (b.disabled = off));
    if (c.status === 'closed') {
      $('shotPh').textContent = 'Tarayıcı kapatıldı. Yeni bir bağlantı ekleyerek tekrar açabilirsin.';
      $('shotPh').classList.remove('hidden');
    }
    $('candBody').innerHTML = c.candidates.length
      ? c.candidates
          .map((x) => {
            const info = [];
            if (x.isMaster) info.push(`${x.variants} çözünürlük, en yüksek ${x.maxHeight}p`);
            else if (x.kind === 'hls') info.push('tek çözünürlük');
            if (x.audios) info.push(`${x.audios} ses`);
            if (x.subs) info.push(`${x.subs} altyazı`);
            if (x.duration) info.push(fmt(x.duration));
            if (x.size) info.push(mb(x.size));
            if (x.live) info.push('canlı');
            const sel = c.selectedId === x.id;
            const kind = x.kind === 'hls' ? 'Akış (HLS)' : 'Video dosyası';
            return `<div class="cand ${sel ? 'sel' : ''}">
              <span class="ct">${kind}${x.inline ? ' <span class="tag">gizli</span>' : ''}${x.strong ? ' <span class="tag host">uygun</span>' : ''}</span>
              ${sel ? '<span class="tag host">Seçili</span>' : isAdmin() ? `<button class="btn ghost sm" data-cand="${x.id}">Bunu oynat</button>` : '<span></span>'}
              <span class="ci">${esc(info.join(' · '))}${x.note ? ` <span style="color:var(--warn)">${esc(x.note)}</span>` : ''}</span>
              <span class="cu">${esc(x.url)}</span></div>`;
          })
          .join('')
      : '<p class="hint">Oynatıcı başlatılıyor, ağ trafiği izleniyor…</p>';
    $('capFrames').innerHTML = (c.frames || []).length
      ? c.frames
          .map((f) => `<div class="frame" style="padding-left:${(f.depth - 1) * 14}px">
            <span><b>${esc(f.title || hostOf(f.url) || 'Başlıksız')}</b> <span class="hint">${f.w}×${f.h}</span></span>
            ${isAdmin() && c.status !== 'closed' ? `<button class="btn ghost sm" data-frame="${esc(f.url)}" title="Bu çerçeveyi üst sayfanın Referer bilgisiyle tek başına aç">Tek başına aç</button>` : '<span></span>'}
            <span class="cu">${esc(f.url)}</span></div>`)
          .join('')
      : '<p class="hint">Henüz yok</p>';
    $('capSubs').innerHTML = c.subtitles.length ? c.subtitles.map((s) => `${esc(s.name)} <span class="tag">${esc(s.lang || '?')}</span> ${s.cues} satır`).join('<br>') : 'Henüz yok';
  }
  $('candBody').onclick = (e) => {
    const id = e.target.closest('[data-cand]')?.dataset.cand;
    if (id) send({ type: 'capture-select', id });
  };
  $('capFrames').onclick = (e) => {
    const url = e.target.closest('[data-frame]')?.dataset.frame;
    if (url) send({ type: 'capture-input', event: { type: 'open-frame', url } });
  };
  const remoteInput = (event) => send({ type: 'capture-input', event });
  $('shot').addEventListener('click', (e) => {
    if (!isAdmin() || room.capture?.status === 'closed') return;
    const r = $('shotImg').getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    remoteInput({ type: 'click', x, y });
    const rip = document.createElement('div');
    rip.className = 'ripple';
    rip.style.left = `${x * 100}%`;
    rip.style.top = `${y * 100}%`;
    $('shot').appendChild(rip);
    setTimeout(() => rip.remove(), 700);
    $('shot').focus();
  });
  // Görüntü odaktayken klavye uzak sayfaya gider
  $('shot').addEventListener('keydown', (e) => {
    if (!isAdmin() || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (e.key.length === 1) remoteInput({ type: 'text', text: e.key });
    else if (['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'PageDown', 'PageUp', 'Home', 'End'].includes(e.key)) remoteInput({ type: 'key', key: e.key });
  });
  $('shot').addEventListener('wheel', (e) => {
    if (!isAdmin()) return;
    e.preventDefault();
    remoteInput({ type: 'scroll', dy: Math.sign(e.deltaY) * 300 });
  }, { passive: false });
  $('capTools').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.closest('form')) return;
    if (b.id === 'capClose') return send({ type: 'capture-close' });
    if (b.dataset.key) remoteInput({ type: 'key', key: b.dataset.key });
    if (b.dataset.ev) remoteInput({ type: b.dataset.ev });
  });
  $('sendText').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('remoteText').value;
    if (t) remoteInput({ type: 'text', text: t });
    $('remoteText').value = '';
  });

  // ------------------------------------------------------------------ oynatıcı
  function applySource() {
    const src = room.source;
    $('empty').classList.toggle('hidden', !!src);
    $('liveBadge').classList.toggle('hidden', !src?.live);
    renderNowbar();
    if (!src) return;
    if (playKey(src) !== loadedPlayUrl) loadPlayer(src);
    renderAvMenu();
    applyTrackPrefs();
  }

  function loadPlayer(src) {
    loadedPlayUrl = playKey(src);
    Object.assign(liveG, { follow: true, paused: false, capH: null, lastStep: 0, okSince: 0, lagSince: 0, minAuto: 0 });
    if (hls) { hls.destroy(); hls = null; }
    subCache.clear();
    const url = `${src.playUrl}?v=${Date.now()}`;
    if (src.kind === 'hls' && window.Hls?.isSupported()) {
      hls = new Hls({
        maxBufferLength: prefs.clientBuf,
        maxMaxBufferLength: Math.max(prefs.clientBuf * 2, 300),
        maxBufferSize: 400 * 1000 * 1000,
        backBufferLength: 60,
        enableWebVTT: false,
        enableCEA708Captions: false,
        renderTextTracksNatively: false,
        startLevel: -1,
        capLevelToPlayerSize: false,
        abrEwmaDefaultEstimate: 5e6,
        liveSyncDurationCount: 3, // canlı: yayının ~3 segment gerisinde dur
      });
      hls.on(Hls.Events.MANIFEST_PARSED, (e, d) => {
        // Sunucuda küçültülen kaliteler yalnızca elle seçilince kullanılır; otomatik mod orijinalde kalır
        const orig = hls.levels.filter((l) => !isTxLevel(l));
        if (orig.length < hls.levels.length) {
          hls.config.minAutoBitrate = Math.min(...orig.map((l) => l.maxBitrate || l.bitrate));
          liveG.minAuto = hls.config.minAutoBitrate;
          const first = hls.levels.indexOf(orig.sort((a, b) => b.height - a.height)[0]);
          if (first >= 0) hls.startLevel = first;
        }
        buildQualityMenu();
        localNotify('info', 'Oynatıcı hazır', `${d.levels.length} çözünürlük: ${d.levels.map((l) => l.height + 'p').join(', ')}`);
        applyQualityPref();
        applyTrackPrefs();
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (e, d) => {
        const l = hls.levels[d.level];
        updateQualityLabel();
        renderNowbar();
        localNotify('debug', `Çözünürlük ${l?.height}p`, `${hls.autoLevelEnabled ? 'otomatik' : 'elle'}, ${(l?.bitrate / 1e6).toFixed(1)} Mbit/s`);
      });
      hls.on(Hls.Events.LEVELS_UPDATED, () => { applyQualityPref(false); });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => { renderAvMenu(); applyTrackPrefs(); });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (e, d) => {
        const t = hls.audioTracks[d.id];
        localNotify('info', 'Ses parçası değişti', t ? `${t.name}${t.lang ? ` (${t.lang})` : ''}` : '');
      });
      hls.on(Hls.Events.ERROR, (e, d) => {
        const desc = `${d.type}/${d.details}${d.response?.code ? ' HTTP ' + d.response.code : ''}`;
        if (!d.fatal) return localNotify('debug', 'Oynatıcı uyarısı', desc);
        lastError = desc;
        localNotify('error', 'Oynatıcı hatası, kurtarılıyor', desc);
        reportEvent('error', 'oynatıcı hatası', desc);
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR) setTimeout(() => hls?.startLoad(), 1000);
        else if (d.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
      });
      hls.on(Hls.Events.FRAG_BUFFERED, () => { lastError = ''; });
      hls.loadSource(url);
      hls.attachMedia(video);
    } else {
      video.src = url;
      buildQualityMenu();
      localNotify('info', 'Oynatıcı hazır', src.kind === 'hls' ? 'Tarayıcının kendi HLS desteği' : 'Doğrudan video dosyası');
    }
    loadSubs();
  }

  // Çözünürlük: kişiye özel, özel menü
  const isTxLevel = (l) => /\/tx\.m3u8/.test(l.uri || (Array.isArray(l.url) ? l.url[0] : l.url) || '');
  const qTag = (h) => (h >= 2160 ? '4K' : h >= 1440 ? '2K' : h >= 720 ? 'HD' : '');
  function buildQualityMenu() { renderQuality(); }
  // Seçilen yükseklikteki en iyi kalite: kaynağın kendisi sunucunun küçülttüğüne, yüksek bitrate düşüğe tercih edilir
  function levelFor(h) {
    if (!hls) return -1;
    const c = hls.levels.map((l, i) => ({ l, i })).filter((x) => x.l.height === h)
      .sort((a, b) => isTxLevel(a.l) - isTxLevel(b.l) || (b.l.bitrate || 0) - (a.l.bitrate || 0))[0];
    return c ? c.i : -1;
  }
  // immediate: tamponu atıp hemen geç (kullanıcı seçince); değilse sıradaki parçadan itibaren
  function applyQualityPref(immediate = true) {
    if (!hls) return renderQuality();
    const want = prefs.quality === 'auto' ? -1 : levelFor(Number(prefs.quality));
    if (immediate) hls.currentLevel = want;
    else hls.nextLevel = want;
    renderQuality();
  }
  // Seçim kendiliğinden kaybolmasın: hls.js hatalı kaliteleri listeden çıkarınca sıra numaraları kayar
  // ya da hata kurtarma otomatiğe döner. Canlıda bağlantı için düşürülmüşse dokunma.
  setInterval(() => {
    if (!hls?.levels?.length || liveG.capH != null) return;
    const want = qCurrentVal() === 'auto' ? -1 : levelFor(Number(prefs.quality));
    if (hls.manualLevel !== want) applyQualityPref(false);
  }, 2000);
  function updateQualityLabel() { renderQuality(); }
  // Döner çark: çevirmek yalnızca göz gezdirir; uygulamak için satıra tıklanır (ya da Enter).
  // Hep 5 satır: ortadaki belirgin, yanındakiler soluk, uçtakiler çok soluk. Fareyle tutup çevrilebilir.
  function makeWheel(wrap, { onChoose, onEscape }) {
    const wheel = wrap.querySelector('.wheel');
    const track = wrap.querySelector('.wheeltrack');
    let opts = [];
    let ih = 38;
    let drag = null;
    let dragged = false;
    const clampI = (i) => Math.max(0, Math.min(opts.length - 1, i));
    const index = () => clampI(Math.round(wheel.scrollTop / ih));
    const scrollTo = (i, smooth) => wheel.scrollTo({ top: clampI(i) * ih, behavior: smooth ? 'smooth' : 'auto' });
    function paint() {
      const c = wheel.scrollTop / ih;
      const mid = Math.round(c);
      track.querySelectorAll('.witem').forEach((el, i) => {
        const d = Math.abs(i - c);
        el.style.transform = `rotateX(${(-(i - c) * 17).toFixed(1)}deg)`;
        // 0 → 1, 1 → .6, 2 → .3, ötesi kaybolur
        el.style.opacity = String(Math.max(0, d <= 1 ? 1 - d * 0.4 : d <= 2 ? 0.6 - (d - 1) * 0.3 : 0.3 - (d - 2) * 0.3).toFixed(3));
        el.classList.toggle('on', i === mid);
        el.setAttribute('aria-selected', String(el.classList.contains('cur')));
      });
    }
    function setCur(val) {
      track.querySelectorAll('.witem').forEach((el) => el.classList.toggle('cur', el.dataset.q === String(val)));
    }
    // Oynatıcı kısaysa satırlar biraz incelir
    function render(list, curVal) {
      opts = list;
      const space = $('player').classList.contains('fs') || innerWidth <= 600 ? 999 : $('player').clientHeight - 150;
      ih = space >= 5 * 38 ? 38 : 30;
      wrap.style.setProperty('--ih', ih + 'px');
      track.innerHTML = list
        .map((o, i) => `<div class="witem${String(o.val) === String(curVal) ? ' cur' : ''}" role="option" data-i="${i}" data-q="${esc(String(o.val))}"><span class="qname">${esc(o.name)}${o.tag ? ` <span class="qtag">${o.tag}</span>` : ''}</span><span class="qdesc">${esc(o.desc || '')}</span></div>`)
        .join('');
      scrollTo(Math.max(0, list.findIndex((o) => String(o.val) === String(curVal))), false);
      paint();
      wheel.focus({ preventScroll: true });
    }
    function choose(i) {
      const o = opts[i];
      if (!o) return;
      scrollTo(i, true);
      onChoose(o, i);
      paint();
    }
    wheel.addEventListener('scroll', () => { requestAnimationFrame(paint); wake(); });
    wheel.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return; // dokunmatikte tarayıcının kendi kaydırması
      dragged = false;
      drag = { y: e.clientY, top: wheel.scrollTop, lastY: e.clientY, lastT: e.timeStamp, v: 0 };
    });
    wheel.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dy = e.clientY - drag.y;
      if (!dragged && Math.abs(dy) < 4) return;
      if (!dragged) {
        dragged = true;
        wheel.setPointerCapture(e.pointerId);
        wheel.classList.add('grab');
      }
      const dt = Math.max(1, e.timeStamp - drag.lastT);
      drag.v = 0.7 * drag.v + 0.3 * ((e.clientY - drag.lastY) / dt);
      drag.lastY = e.clientY;
      drag.lastT = e.timeStamp;
      wheel.scrollTop = drag.top - dy;
    });
    const endDrag = () => {
      if (!drag) return;
      const v = drag.v;
      drag = null;
      if (!dragged) return;
      wheel.classList.remove('grab');
      // Bırakınca hıza göre en fazla iki satır daha döner, sonra en yakın satıra oturur
      const fling = Math.max(-2 * ih, Math.min(2 * ih, v * 120));
      scrollTo(Math.round((wheel.scrollTop - fling) / ih), true);
    };
    wheel.addEventListener('pointerup', endDrag);
    wheel.addEventListener('pointercancel', endDrag);
    wheel.addEventListener('click', (e) => {
      e.stopPropagation();
      if (dragged) { dragged = false; return; }
      // Satırlar eğik durduğu için aralarına düşen tıklamalar da sayılsın: hangi satır yüksekliğine tıklandıysa o
      const r = wheel.getBoundingClientRect();
      const i = Math.round(wheel.scrollTop / ih) + Math.floor((e.clientY - r.top) / ih) - 2;
      if (i >= 0 && i < opts.length) choose(i);
    });
    wheel.addEventListener('keydown', (e) => {
      const i = index();
      if (e.key === 'ArrowUp') { e.preventDefault(); scrollTo(i - 1, true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); scrollTo(i + 1, true); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(i); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onEscape(); }
    });
    return { render, setCur, paint };
  }

  // Kalite seçimi
  const qCurrentVal = () => (!hls || prefs.quality === 'auto' || !hls.levels.some((l) => l.height === Number(prefs.quality)) ? 'auto' : prefs.quality);
  const qWheel = makeWheel($('qWheelWrap'), {
    onChoose: (o) => {
      if (!hls || (o.val === qCurrentVal() && liveG.capH == null)) return;
      if (liveG.capH != null) {
        // Elle seçim canlıdaki otomatik düşürmeyi kaldırır
        liveG.capH = null;
        hls.autoLevelCapping = -1;
        hls.config.minAutoBitrate = liveG.minAuto;
        liveG.lastStep = Date.now();
        liveG.okSince = 0;
      }
      prefs.quality = o.val;
      savePrefs();
      applyQualityPref();
      localNotify('info', 'Görüntü kalitesi kaydedildi', o.val === 'auto' ? 'Bağlantına göre otomatik' : `${o.val}p, yalnızca senin için`);
    },
    onEscape: () => { qOpen(false); $('qBtn').focus(); },
  });
  function renderQuality() {
    const cur = hls?.levels[hls.currentLevel];
    const auto = qCurrentVal() === 'auto';
    const shownH = auto ? cur?.height : Number(prefs.quality);
    // Etikette her zaman gerçekte oynayan kalite; seçimden farklıysa ikisi de yazılır
    const lowered = liveG.capH != null && cur;
    $('qLabel').innerHTML = !hls ? (room.source?.kind === 'file' ? 'Orijinal' : 'Otomatik')
      : lowered ? `<span class="qauto">Düşürüldü · </span>${cur.height}p`
      : auto ? (cur ? `<span class="qauto">Otomatik · </span>${cur.height}p` : 'Otomatik')
      : cur && cur.height !== Number(prefs.quality) ? `${prefs.quality}p<span class="qauto"> · şu an ${cur.height}p</span>` : `${prefs.quality}p`;
    const tag = shownH ? qTag(shownH) : '';
    $('qBadge').textContent = tag;
    $('qBadge').classList.toggle('hidden', !tag);
    const autoDesc = $('qList').querySelector('[data-q="auto"] .qdesc');
    if (autoDesc) autoDesc.textContent = cur ? `şu an ${cur.height}p` : '';
    qWheel.setCur(qCurrentVal());
  }
  function qualityOptions() {
    if (!hls) return [{ val: 'auto', name: room.source?.kind === 'file' ? 'Orijinal dosya' : 'Tarayıcının seçtiği', desc: 'tek kalite' }];
    const cur = hls.levels[hls.currentLevel];
    const levels = hls.levels.map((l) => l).sort((x, y) => y.height - x.height || isTxLevel(x) - isTxLevel(y) || y.bitrate - x.bitrate).filter((l, i, arr) => arr.findIndex((z) => z.height === l.height) === i);
    const mbit = (l) => (l.bitrate ? `${(l.bitrate / 1e6).toFixed(1)} Mbit/s` : '');
    return [{ val: 'auto', name: 'Otomatik', desc: cur ? `şu an ${cur.height}p` : '' }, ...levels.map((l) => ({ val: String(l.height), name: `${l.height}p`, tag: qTag(l.height), desc: isTxLevel(l) ? `küçültülür · ${mbit(l)}` : mbit(l) }))];
  }
  const qOpen = (on) => {
    $('qMenu').classList.toggle('hidden', !on);
    $('qBtn').setAttribute('aria-expanded', String(on));
    if (!on) return;
    $('avMenu').classList.add('hidden');
    qWheel.render(qualityOptions(), qCurrentVal());
  };
  $('qBtn').onclick = (e) => { e.stopPropagation(); qOpen($('qMenu').classList.contains('hidden')); };
  document.addEventListener('click', (e) => {
    if (!$('qMenu').contains(e.target) && !$('qBtn').contains(e.target)) qOpen(false);
  });

  // Ses ve altyazı
  const effective = () => {
    const d = room.defaults || {};
    if (me?.isHost || prefs.followHost) return { audio: d.audio, sub1: d.sub1, sub2: d.sub2 };
    return { audio: prefs.audio, sub1: prefs.sub1, sub2: prefs.sub2 };
  };
  const subName = (id) => room.source?.subtitles.find((s) => s.id === id)?.name;
  const describeDefaults = () => {
    const d = room.defaults || {};
    return `Ses: ${d.audio?.name || 'varsayılan'}, altyazı: ${subName(d.sub1) || 'kapalı'}${d.sub2 ? ' ve ' + subName(d.sub2) : ''}`;
  };

  // Ses ve altyazı seçenekleri; menüde birer satır, dokununca çark açılır
  const avOpts = { audio: [], sub1: [], sub2: [] };
  const AV_SEL = { audio: 'audioSel', sub1: 'sub1Sel', sub2: 'sub2Sel' };
  const AV_TITLE = { audio: 'Ses', sub1: 'Altyazı', sub2: 'İkinci altyazı' };
  function renderAvMenu() {
    const src = room.source;
    const eff = effective();
    $('followHost').checked = prefs.followHost;
    const audios = hls?.audioTracks?.length ? hls.audioTracks.map((t) => ({ name: t.name, lang: t.lang })) : src?.audios || [];
    avOpts.audio = audios.length ? audios.map((a, i) => ({ val: String(i), name: a.name, desc: a.lang || '' })) : [{ val: '', name: 'Tek ses parçası', desc: '' }];
    const ai = audios.findIndex((a) => eff.audio && a.name === eff.audio.name && (a.lang || '') === (eff.audio.lang || ''));
    const subs = (src?.subtitles || []).map((s) => ({ val: s.id, name: s.name, desc: [s.lang, s.ready ? '' : 'hazırlanıyor'].filter(Boolean).join(' · ') }));
    avOpts.sub1 = [{ val: '', name: 'Kapalı', desc: '' }, ...subs];
    avOpts.sub2 = [{ val: '', name: 'Kapalı', desc: '' }, ...subs];
    const fill = (kind, val) => {
      const sel = $(AV_SEL[kind]);
      sel.innerHTML = avOpts[kind].map((o) => `<option value="${esc(o.val)}">${esc(o.name)}</option>`).join('');
      sel.value = val;
      const o = avOpts[kind].find((x) => x.val === sel.value) || avOpts[kind][0];
      const btn = document.querySelector(`.pick[data-kind="${kind}"]`);
      btn.querySelector('.pv').textContent = o?.name || '';
      btn.querySelector('.pl').textContent = o?.desc ? o.desc.split(' · ')[0] : '';
    };
    fill('audio', ai >= 0 ? String(ai) : avOpts.audio[0].val);
    fill('sub1', eff.sub1 || '');
    fill('sub2', eff.sub2 || '');
    document.querySelector('.pick[data-kind="audio"]').disabled = audios.length < 2;
  }
  let avKind = null;
  const avWheel = makeWheel($('avWheelWrap'), {
    onChoose: (o) => {
      const kind = avKind;
      const sel = $(AV_SEL[kind]);
      if (sel.value !== o.val) {
        sel.value = o.val;
        onAvChange(kind);
      }
      setTimeout(() => { if (avKind === kind) avPick(null); }, 280);
    },
    onEscape: () => avPick(null),
  });
  function avPick(kind) {
    const back = avKind;
    avKind = kind;
    $('avMain').classList.toggle('hidden', !!kind);
    const views = { os: 'avOs', style: 'avStyle' };
    $('avPick').classList.toggle('hidden', !kind || kind in views);
    for (const [k, id] of Object.entries(views)) $(id).classList.toggle('hidden', kind !== k);
    $('avMenu').classList.toggle('picking', !!kind);
    if (!kind) return back && (back in views ? $(back + 'Open') : document.querySelector(`.pick[data-kind="${back}"]`))?.focus({ preventScroll: true });
    if (kind === 'os') return osShow();
    if (kind === 'style') return renderSubStyle();
    $('pickTitle').textContent = AV_TITLE[kind];
    avWheel.render(avOpts[kind], $(AV_SEL[kind]).value);
  }
  document.querySelectorAll('.pick[data-kind]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); avPick(b.dataset.kind); }));
  $('pickBack').onclick = (e) => { e.stopPropagation(); avPick(null); };

  // ---- Altyazı görünümü: kişiye özel; yazı ve kenar rengi, yazı tipi, arka plan kutusu ----
  const SUB_DEF = { color: '#ffffff', color2: '#bfe6ff', font: 'site', weight: '500', edge: 'shadow', edgeColor: '#000000', edgeWidth: 2, bg: 'box', bgColor: '#000000', bgAlpha: 62, pos: 10 };
  const SUB_SW = {
    color: ['#ffffff', '#fff1a8', '#ffd84d', '#bfe6ff', '#b9f2cf', '#ffc6e3'],
    color2: ['#bfe6ff', '#ffffff', '#fff1a8', '#b9f2cf', '#ffc6e3', '#c9c3ff'],
    edgeColor: ['#000000', '#0c0f1f', '#3a2a10', '#ffffff'],
    bgColor: ['#000000', '#0c0f1f', '#1d2343', '#2b2b2b', '#ffffff'],
  };
  const SUB_FONTS = { site: '', system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', serif: 'Georgia, "Times New Roman", serif' };
  let subStyle = { ...SUB_DEF };
  try { subStyle = { ...SUB_DEF, ...JSON.parse(localStorage.getItem('w2g-substyle') || '{}') }; } catch {}
  const rgbA = (hex, a) => {
    const n = parseInt(String(hex).slice(1), 16) || 0;
    return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`;
  };
  function subShadow(st) {
    if (st.edge === 'shadow') return `0 1px 2px ${rgbA(st.edgeColor, 0.95)}, 0 0 6px ${rgbA(st.edgeColor, 0.6)}`;
    if (st.edge !== 'outline') return 'none';
    // Her yöne sıfır bulanıklıklı gölge: tüm tarayıcılarda düzgün dış çerçeve
    const w = Number(st.edgeWidth) || 2;
    const out = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      out.push(`${(Math.cos(a) * w).toFixed(2)}px ${(Math.sin(a) * w).toFixed(2)}px 0 ${st.edgeColor}`);
    }
    return out.join(', ');
  }
  function applySubStyle() {
    const st = subStyle;
    for (const el of [$('subs'), $('subPrev')]) {
      el.style.setProperty('--sub-color', st.color);
      el.style.setProperty('--sub2-color', st.color2);
      el.style.setProperty('--sub-weight', st.weight);
      el.style.setProperty('--sub-font', SUB_FONTS[st.font] || 'inherit');
      el.style.setProperty('--sub-shadow', subShadow(st));
      el.style.setProperty('--sub-bg', st.bg === 'box' ? rgbA(st.bgColor, st.bgAlpha / 100) : 'transparent');
      el.style.setProperty('--sub-pos', `${Number(st.pos) || 0}%`);
    }
  }
  function renderSubStyle() {
    const st = subStyle;
    document.querySelectorAll('#avStyle .swatches').forEach((box) => {
      const k = box.dataset.k;
      const cur = String(st[k]).toLowerCase();
      const preset = SUB_SW[k].includes(cur);
      box.innerHTML = SUB_SW[k].map((c) => `<button type="button" class="sw${c === cur ? ' on' : ''}" data-v="${c}" style="--sw:${c}" aria-label="${c}" aria-pressed="${c === cur}"></button>`).join('')
        + `<label class="sw custom${preset ? '' : ' on'}" title="Özel renk" style="--sw:${cur}"><input type="color" value="${cur}" aria-label="Özel renk" /></label>`;
    });
    document.querySelectorAll('#avStyle .segs').forEach((g) => g.querySelectorAll('button').forEach((b) => {
      const on = String(st[g.dataset.k]) === b.dataset.v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }));
    const show = { edge: st.edge !== 'none', outline: st.edge === 'outline', box: st.bg === 'box' };
    document.querySelectorAll('#avStyle [data-when]').forEach((el) => el.classList.toggle('hidden', !show[el.dataset.when]));
    $('edgeWidth').value = st.edgeWidth;
    $('edgeVal').textContent = `${Number(st.edgeWidth).toFixed(1)} px`;
    $('subPos').value = st.pos;
    $('posVal').textContent = st.pos ? `alttan %${st.pos}` : 'en altta';
    $('bgAlpha').value = st.bgAlpha;
    $('bgVal').textContent = `%${st.bgAlpha}`;
  }
  function setSubStyle(patch, rerender = true) {
    subStyle = { ...subStyle, ...patch };
    localStorage.setItem('w2g-substyle', JSON.stringify(subStyle));
    applySubStyle();
    if (rerender) renderSubStyle();
  }
  $('avStyle').addEventListener('click', (e) => {
    e.stopPropagation();
    const sw = e.target.closest('.swatches button.sw');
    if (sw) return setSubStyle({ [sw.closest('.swatches').dataset.k]: sw.dataset.v });
    const seg = e.target.closest('.segs button');
    if (seg) return setSubStyle({ [seg.closest('.segs').dataset.k]: seg.dataset.v });
  });
  $('avStyle').addEventListener('input', (e) => {
    const t = e.target;
    if (t.type === 'color') {
      t.parentElement.style.setProperty('--sw', t.value);
      return setSubStyle({ [t.closest('.swatches').dataset.k]: t.value }, false);
    }
    if (t.id === 'edgeWidth') { setSubStyle({ edgeWidth: Number(t.value) }, false); $('edgeVal').textContent = `${Number(t.value).toFixed(1)} px`; }
    if (t.id === 'subPos') { setSubStyle({ pos: Number(t.value) }, false); $('posVal').textContent = Number(t.value) ? `alttan %${t.value}` : 'en altta'; wake(); }
    if (t.id === 'bgAlpha') { setSubStyle({ bgAlpha: Number(t.value) }, false); $('bgVal').textContent = `%${t.value}`; }
  });
  $('avStyle').addEventListener('change', (e) => { if (e.target.type === 'color') renderSubStyle(); });
  $('styleOpen').onclick = (e) => { e.stopPropagation(); avPick('style'); };
  $('styleBack').onclick = (e) => { e.stopPropagation(); avPick(null); };
  $('styleReset').onclick = (e) => { e.stopPropagation(); setSubStyle({ ...SUB_DEF }); localNotify('info', 'Altyazı görünümü sıfırlandı', ''); };
  applySubStyle();

  // ---- OpenSubtitles: herkes kendi anahtarıyla, doğrudan kendi tarayıcısından arar ve indirir ----
  // İndirilen altyazı sunucu üzerinden odaya eklenir; böylece herkes listede görür ve seçebilir.
  const OS_UA = 'ReisubW2G v0.1';
  const OS_LANGS = [['tr', 'Türkçe'], ['en', 'İngilizce'], ['de', 'Almanca'], ['fr', 'Fransızca'], ['es', 'İspanyolca'], ['ar', 'Arapça'], ['ru', 'Rusça']];
  const osConf = () => { try { return JSON.parse(localStorage.getItem('w2g-os') || '{}'); } catch { return {}; } };
  const osSave = (c) => localStorage.setItem('w2g-os', JSON.stringify(c));
  let osResults = [];
  let osBusy = false;
  async function osApi(path, { method = 'GET', body, base } = {}) {
    const c = osConf();
    const h = { 'Api-Key': c.key || '', 'X-User-Agent': OS_UA, Accept: 'application/json' };
    if (body) h['Content-Type'] = 'application/json';
    if (c.token) h.Authorization = `Bearer ${c.token}`;
    const host = base || (c.token && c.base) || 'api.opensubtitles.com';
    let r;
    try {
      r = await fetch(`https://${host}/api/v1${path}`, { method, headers: h, body: body && JSON.stringify(body) });
    } catch {
      throw new Error('OpenSubtitles\'a ulaşılamadı (bağlantı ya da tarayıcı engeli)');
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = j.message || j.error || (Array.isArray(j.errors) ? j.errors.join(', ') : '') || `HTTP ${r.status}`;
      const e = new Error(r.status === 401 || r.status === 403 ? `Anahtar ya da oturum kabul edilmedi: ${msg}` : msg);
      e.status = r.status;
      e.body = j;
      throw e;
    }
    return j;
  }
  // Sayfa başlığından arama metni: site adı, "izle", "Türkçe altyazılı" gibi ekler atılır; yıl, sezon, bölüm ayrılır
  const OS_STOP = new Set(['izle', 'türkçe', 'turkce', 'altyazılı', 'altyazili', 'altyazı', 'dublaj', 'dublajlı', 'full', 'hd', 'fullhd', 'tek', 'parça', 'parca', 'online', 'bedava', 'ücretsiz', 'film', 'filmi', 'dizi', 'dizisi', 'watch', 'free', 'subtitle', 'subtitles', '1080p', '720p', '480p', '4k', 'hdrip', 'webrip', 'bluray', 'mp4', 'mkv', 'avi', 'webm', 'hls']);
  function osGuess() {
    let t = String(room.source?.title || '');
    const parts = t.split(/\s+[|–—·]\s+|\s+-\s+/).filter(Boolean);
    t = parts.sort((a, b) => b.length - a.length)[0] || '';
    const out = { query: '', year: null, season: null, episode: null };
    let m = /\bS(\d{1,2})\s*E(\d{1,3})\b/i.exec(t) || /(\d{1,2})\s*\.\s*sezon\D{0,5}(\d{1,3})\s*\.\s*b[öo]l[üu]m/i.exec(t);
    if (m) { out.season = Number(m[1]); out.episode = Number(m[2]); t = t.replace(m[0], ' '); }
    m = /\b(19\d{2}|20\d{2})\b/.exec(t);
    if (m) { out.year = Number(m[1]); t = t.replace(m[0], ' '); }
    out.query = t.replace(/[\[\](){}"“”'’:;,!?_]+/g, ' ').split(/\s+/).filter((w) => w && !OS_STOP.has(w.toLocaleLowerCase('tr'))).join(' ');
    return out;
  }
  function osRenderLangs() {
    const on = osConf().langs || ['tr', 'en'];
    $('osLangs').innerHTML = OS_LANGS.map(([c, n]) => `<button type="button" class="oschip${on.includes(c) ? ' on' : ''}" data-l="${c}" aria-pressed="${on.includes(c)}" title="${n}">${c.toUpperCase()}</button>`).join('');
  }
  $('osLangs').onclick = (e) => {
    const b = e.target.closest('.oschip');
    if (!b) return;
    const c = osConf();
    let on = c.langs || ['tr', 'en'];
    on = on.includes(b.dataset.l) ? on.filter((x) => x !== b.dataset.l) : [...on, b.dataset.l];
    if (!on.length) on = [b.dataset.l];
    osSave({ ...c, langs: on });
    osRenderLangs();
  };
  function osNote(text, bad) {
    $('osNote').textContent = text || '';
    $('osNote').classList.toggle('bad', !!bad);
  }
  function osShow() {
    const c = osConf();
    const hasKey = !!c.key;
    $('osKeyForm').classList.toggle('hidden', hasKey);
    $('osSearch').classList.toggle('hidden', !hasKey);
    $('osRes').classList.toggle('hidden', !hasKey);
    $('osAcct').textContent = hasKey ? (c.user ? c.user : 'Anahtar') : '';
    $('osAcct').classList.toggle('hidden', !hasKey);
    $('osForget').classList.toggle('hidden', !hasKey);
    osRenderLangs();
    if (!hasKey) {
      osNote('');
      return $('osKey').focus({ preventScroll: true });
    }
    if (!$('osQuery').value) $('osQuery').value = osGuess().query;
    if (!osResults.length) osNote(c.user ? `${c.user} olarak giriş yapıldı.` : 'Anahtarla, giriş yapmadan kullanıyorsun; indirme hakkı daha az.');
    else osRenderResults();
    $('osQuery').focus({ preventScroll: true });
  }
  $('osOpen').onclick = (e) => { e.stopPropagation(); avPick('os'); };
  $('osBack').onclick = (e) => { e.stopPropagation(); avPick(null); };
  $('osAcct').onclick = (e) => {
    e.stopPropagation();
    const c = osConf();
    $('osKey').value = c.key || '';
    $('osUser').value = c.user || '';
    $('osKeyForm').classList.toggle('hidden');
    $('osForget').classList.remove('hidden');
  };
  $('osForget').onclick = () => {
    osSave({ langs: osConf().langs });
    $('osKey').value = $('osUser').value = $('osPass').value = '';
    osResults = [];
    $('osRes').innerHTML = '';
    osShow();
    localNotify('info', 'OpenSubtitles anahtarın silindi', 'Bu tarayıcıda kayıtlı değil artık');
  };
  $('osKeyForm').onsubmit = async (e) => {
    e.preventDefault();
    const key = $('osKey').value.trim();
    const user = $('osUser').value.trim();
    const pass = $('osPass').value;
    if (!key) return osNote('API anahtarını yapıştır.', true);
    osNote('Anahtar deneniyor…');
    const prev = osConf();
    osSave({ langs: prev.langs, key });
    try {
      await osApi('/infos/formats');
      if (user && pass) {
        const j = await osApi('/login', { method: 'POST', body: { username: user, password: pass } });
        osSave({ langs: prev.langs, key, token: j.token, base: j.base_url || 'api.opensubtitles.com', user: j.user?.username || user, allowed: j.user?.allowed_downloads });
      }
      $('osPass').value = '';
      $('osKeyForm').classList.add('hidden');
      const c = osConf();
      localNotify('success', 'OpenSubtitles hazır', c.user ? `${c.user} olarak giriş yapıldı${c.allowed ? `, günde ${c.allowed} indirme` : ''}` : 'Anahtar kaydedildi (yalnızca bu tarayıcıda)');
      osShow();
    } catch (err) {
      $('osPass').value = '';
      osSave(prev.key ? prev : { langs: prev.langs });
      osNote(err.message, true);
    }
  };
  $('osSearch').onsubmit = async (e) => {
    e.preventDefault();
    if (osBusy) return;
    const g = osGuess();
    const q = $('osQuery').value.trim();
    if (!q) return osNote('Aranacak bir ad yaz.', true);
    const langs = (osConf().langs || ['tr', 'en']).slice().sort();
    const p = new URLSearchParams({ query: q.toLocaleLowerCase('tr'), languages: langs.join(',') });
    if (q === g.query) {
      if (g.year) p.set('year', g.year);
      if (g.season) { p.set('season_number', g.season); p.set('episode_number', g.episode); }
    }
    osBusy = true;
    osNote('Aranıyor…');
    $('osRes').innerHTML = '';
    try {
      const h = await fetch(`/api/rooms/${roomId}/moviehash`).then((r) => r.json()).catch(() => ({}));
      if (h.hash) p.set('moviehash', h.hash);
      const j = await osApi(`/subtitles?${p}`);
      const order = osConf().langs || ['tr', 'en'];
      osResults = (j.data || [])
        .map((d) => d.attributes || {})
        .filter((a) => a.files?.length)
        .sort((a, b) => (b.moviehash_match ? 1 : 0) - (a.moviehash_match ? 1 : 0) || order.indexOf(a.language) - order.indexOf(b.language) || (b.download_count || 0) - (a.download_count || 0))
        .slice(0, 40);
      osRenderResults();
      osNote(osResults.length ? `${j.total_count ?? osResults.length} sonuç. Birine dokununca odaya eklenir, herkes görür.` : 'Sonuç yok. Adı kısaltmayı ya da başka dil eklemeyi dene.');
    } catch (err) {
      osNote(err.message, true);
      if (err.status === 401 || err.status === 403) $('osAcct').click();
    } finally {
      osBusy = false;
    }
  };
  const fmtCount = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} ${I18N.lang === 'en' ? 'K' : 'B'}` : String(n || 0));
  const osInRoom = (fid) => room.source?.subtitles.find((s) => s.osFileId === fid);
  function osRenderResults() {
    $('osRes').innerHTML = osResults
      .map((a, i) => {
        const f = a.files[0];
        const fd = a.feature_details || {};
        const what = [fd.title || fd.movie_name, fd.year, fd.season_number ? `S${String(fd.season_number).padStart(2, '0')}E${String(fd.episode_number || 0).padStart(2, '0')}` : ''].filter(Boolean).join(' · ');
        const tags = [
          a.moviehash_match ? '<b class="ostag ok">birebir</b>' : '',
          osInRoom(f.file_id) ? '<b class="ostag">odada</b>' : '',
          a.hearing_impaired ? '<span class="ostag dim" title="İşitme engelliler için">İE</span>' : '',
          a.ai_translated || a.machine_translated ? '<span class="ostag dim" title="Makine çevirisi">çeviri</span>' : '',
        ].join('');
        return `<button type="button" class="ositem" role="listitem" data-i="${i}"><span class="osrel" translate="no">${esc(a.release || f.file_name || 'Adsız')}</span><span class="osmeta"><b class="oslang">${esc((a.language || '?').toUpperCase())}</b><span>↓ ${fmtCount(a.download_count)}</span>${what ? `<span class="oswhat">${esc(what)}</span>` : ''}${tags}</span></button>`;
      })
      .join('');
  }
  function osDecode(buf) {
    const utf8 = new TextDecoder('utf-8').decode(buf);
    return utf8.includes('\uFFFD') ? new TextDecoder('windows-1254').decode(buf) : utf8; // eski Türkçe altyazılar
  }
  function selectSub(id) {
    renderAvMenu();
    $('sub1Sel').value = id;
    if ($('sub1Sel').value === id) onAvChange('sub1');
  }
  $('osRes').onclick = async (e) => {
    e.stopPropagation();
    const b = e.target.closest('.ositem');
    if (!b || osBusy) return;
    const a = osResults[Number(b.dataset.i)];
    const f = a.files[0];
    const have = osInRoom(f.file_id);
    if (have) {
      selectSub(have.id);
      return osNote(`Bu altyazı zaten odada; senin için seçildi.`);
    }
    osBusy = true;
    b.classList.add('busy');
    osNote('İndiriliyor…');
    try {
      const d = await osApi('/download', { method: 'POST', body: { file_id: f.file_id } });
      const name = `${a.release || f.file_name || 'OpenSubtitles'}`.slice(0, 120);
      // Dosyayı önce kendi tarayıcımız indirir; olmazsa bağlantıyı sunucu dener
      let text = null;
      try {
        const fr = await fetch(d.link);
        if (fr.ok) text = osDecode(await fr.arrayBuffer());
      } catch {}
      const r = await fetch(`/api/rooms/${roomId}/opensubtitles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ link: d.link, text, fileId: f.file_id, name, lang: a.language, by: me?.name }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      // Kaynak güncellemesi WebSocket ile gelir; altyazı listede görününce seç
      for (let k = 0; k < 30 && !room.source?.subtitles.some((s) => s.id === j.id); k++) await new Promise((res) => setTimeout(res, 100));
      selectSub(j.id);
      const left = d.remaining != null ? ` Bugün ${d.remaining} indirme hakkın kaldı${d.reset_time ? ` (${d.reset_time} sonra yenilenir)` : ''}.` : '';
      osNote(`Eklendi ve seçildi; odadaki herkes listede görüyor.${left}`);
      osRenderResults();
    } catch (err) {
      const quota = err.status === 406 || err.status === 429 || /quota|limit|allowed/i.test(err.message);
      osNote(quota ? `İndirme hakkın doldu: ${err.message}` : err.message, true);
    } finally {
      osBusy = false;
      b.classList.remove('busy');
    }
  };

  function applyTrackPrefs() {
    const eff = effective();
    if (hls?.audioTracks?.length && eff.audio) {
      const idx = hls.audioTracks.findIndex((t) => t.name === eff.audio.name && (t.lang || '') === (eff.audio.lang || ''));
      if (idx >= 0 && hls.audioTrack !== idx) hls.audioTrack = idx;
    }
    loadSubs();
  }

  function onAvChange(kind) {
    const audios = hls?.audioTracks?.length ? hls.audioTracks : room.source?.audios || [];
    const a = audios[Number($('audioSel').value)];
    const sel = { audio: a ? { name: a.name, lang: a.lang || '' } : null, sub1: $('sub1Sel').value || null, sub2: $('sub2Sel').value || null };
    if (me?.isHost) {
      send({ type: 'defaults', defaults: { [kind]: sel[kind] } });
      room.defaults = { ...room.defaults, [kind]: sel[kind] };
    } else {
      if (prefs.followHost) {
        const d = room.defaults || {};
        prefs.audio = d.audio; prefs.sub1 = d.sub1; prefs.sub2 = d.sub2;
        prefs.followHost = false;
        localNotify('info', 'Kendi ses ve altyazı seçimin geçerli', 'Oda ayarlarına dönmek için menüdeki anahtarı aç');
      }
      prefs[kind] = sel[kind];
      savePrefs();
    }
    renderAvMenu();
    applyTrackPrefs();
  }
  $('followHost').onchange = (e) => {
    prefs.followHost = e.target.checked;
    savePrefs();
    renderAvMenu();
    applyTrackPrefs();
    localNotify('info', prefs.followHost ? 'Oda ses/altyazı ayarları uygulanıyor' : 'Kendi ses ve altyazı seçimin geçerli', prefs.followHost ? describeDefaults() : '');
  };
  for (const k of Object.keys(AV_SEL)) $(AV_SEL[k]).addEventListener('change', () => onAvChange(k));
  $('avBtn').onclick = (e) => { e.stopPropagation(); $('qMenu').classList.add('hidden'); avPick(null); $('avMenu').classList.toggle('hidden'); renderAvMenu(); };
  document.addEventListener('click', (e) => {
    if (!$('avMenu').contains(e.target) && !$('avBtn').contains(e.target)) $('avMenu').classList.add('hidden');
  });
  $('subOffset').oninput = (e) => { prefs.subOffset = Number(e.target.value); $('offVal').textContent = `${prefs.subOffset.toFixed(1)} sn`; };
  $('subSize').value = prefs.subSize;
  $('subs').style.setProperty('--subsize', prefs.subSize + 'px');
  $('sizeVal').textContent = `${prefs.subSize} px`;
  $('subSize').oninput = (e) => { prefs.subSize = Number(e.target.value); $('sizeVal').textContent = `${prefs.subSize} px`; $('subs').style.setProperty('--subsize', prefs.subSize + 'px'); savePrefs(); };
  $('addSubBtn').onclick = () => $('subFile').click();
  $('subFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const text = await f.text();
    const r = await fetch(`/api/rooms/${roomId}/subtitle`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: f.name, text }) });
    const j = await r.json();
    if (!r.ok) localNotify('error', 'Altyazı eklenemedi', j.error);
    e.target.value = '';
  };

  async function getCues(id) {
    if (!id) return null;
    const c = subCache.get(id);
    if (c) return c;
    const p = fetch(`/subs/${roomId}/${id}.vtt`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((t) => {
        const cues = W2GSubs.parseVtt(t);
        subCache.set(id, cues);
        localNotify('debug', `Altyazı yüklendi: ${subName(id)}`, `${cues.length} satır`);
        return cues;
      })
      .catch((e) => {
        subCache.delete(id);
        localNotify('warn', 'Altyazı yüklenemedi', `${subName(id)}: ${e.message}`);
        return null;
      });
    subCache.set(id, p);
    return p;
  }
  async function loadSubs() {
    const eff = effective();
    subCues.sub1 = await getCues(eff.sub1);
    subCues.sub2 = eff.sub2 && eff.sub2 !== eff.sub1 ? await getCues(eff.sub2) : null;
  }
  const lastSubHtml = ['', ''];
  function renderSubs() {
    const t = video.currentTime - prefs.subOffset;
    const h1 = subCues.sub1 ? W2GSubs.active(subCues.sub1, t).map((c) => `<div class="cue">${W2GSubs.cueHtml(c.text)}</div>`).join('') : '';
    const h2 = subCues.sub2 ? W2GSubs.active(subCues.sub2, t).map((c) => `<div class="cue">${W2GSubs.cueHtml(c.text)}</div>`).join('') : '';
    if (h1 !== lastSubHtml[0]) { $('subs').querySelector('.sub1').innerHTML = h1; lastSubHtml[0] = h1; }
    if (h2 !== lastSubHtml[1]) { $('subs').querySelector('.sub2').innerHTML = h2; lastSubHtml[1] = h2; }
  }

  // ------------------------------------------------------------------ senkron
  const expectedPos = () => {
    const s = room.state;
    if (!s.playing) return s.position;
    return s.position + Math.max(0, serverNow() - s.updatedAt) / 1000;
  };
  const shouldPlay = () => room.state.playing && serverNow() >= room.state.updatedAt;
  let lastDrift = 0;

  // ---- Canlı yayın: herkes kendi oynatıcısında ----
  // Kimse kimseyi beklemez. Bağlantı yetişmezse kalite adım adım (gerekirse 144p'ye kadar) düşer;
  // yine de çok geride kalınırsa yayının ucuna atlanır. Bilerek durduran ya da geri saran olduğu yerde kalır.
  const liveTd = () => hls?.levels?.[hls.currentLevel]?.details?.targetduration || 2;
  const liveEdge = () => hls?.liveSyncPosition ?? stats?.live?.at ?? (room.source?.duration || 0);
  const liveLatency = () => Math.max(0, liveEdge() - video.currentTime);
  const byHeight = () => hls.levels.map((l, i) => ({ h: l.height, i, b: l.bitrate })).sort((a, b) => a.h - b.h || a.b - b.b);
  function liveStepDown(why) {
    // Bir alt kaliteye in (en düşüğe kadar, sunucunun ürettiği 144p dahil)
    if (!hls) return;
    const cur = liveG.capH ?? hls.levels[hls.currentLevel]?.height ?? Infinity;
    const lower = byHeight().filter((x) => x.h < cur).pop();
    if (!lower) return;
    liveG.capH = lower.h;
    hls.config.minAutoBitrate = 0;
    hls.autoLevelCapping = lower.i;
    if (hls.autoLevelEnabled) hls.nextAutoLevel = lower.i;
    else hls.nextLevel = lower.i;
    localNotify('warn', why, `Kalite ${lower.h}p'ye düşürüldü`);
    renderQuality();
  }
  function liveUncap() {
    liveG.capH = null;
    hls.autoLevelCapping = -1;
    hls.config.minAutoBitrate = liveG.minAuto;
    applyQualityPref(false);
    localNotify('success', 'Bağlantı toparlandı', 'Kalite sınırı kaldırıldı');
  }
  function goLive() {
    liveG.follow = true;
    liveG.paused = false;
    liveG.lagSince = 0;
    video.currentTime = liveEdge();
    video.play().catch(() => {});
    renderState();
  }
  function liveLoop() {
    lastDrift = 0;
    if (liveG.paused) {
      if (!video.paused) video.pause();
      video.playbackRate = 1;
      stalledSince = null;
      return;
    }
    if (video.paused && !video.ended) video.play().catch((err) => {
      if (err.name === 'NotAllowedError' && !autoplayBlocked) {
        autoplayBlocked = true;
        video.muted = true;
        video.play().catch(() => {});
        localNotify('warn', 'Tarayıcın sesli otomatik oynatmaya izin vermedi', 'Video sessiz başladı; sesi açmak için hoparlör düğmesine bas');
        renderState();
      }
    });
    if (video.readyState < 3) stalledSince ||= Date.now();
    else stalledSince = null;
    if (!hls || !liveG.follow) {
      video.playbackRate = 1;
      return;
    }
    const td = liveTd();
    const lat = liveLatency();
    const soft = Math.max(6, 2 * td);
    const hard = Math.max(25, 6 * td);
    const now = Date.now();
    const stalling = stalledSince && now - stalledSince > 1500;
    if (lat > hard) {
      // Çok geride kaldı: yayının ucuna atla, bağlantı yetmediği belli, kaliteyi de düşür
      video.currentTime = liveEdge();
      liveStepDown('Canlıdan çok geride kaldın, yayının ucuna atlandı');
      Object.assign(liveG, { lastStep: now, okSince: 0, lagSince: 0 });
      return;
    }
    if (stalling) {
      // Takılıyor: bağlantı bu kaliteye yetmiyor
      if (now - liveG.lastStep > 6000) {
        liveStepDown('Bağlantın canlıya yetişmiyor');
        liveG.lastStep = now;
      }
      liveG.okSince = 0;
      return;
    }
    if (lat > soft) {
      // Takılmıyor ama geride: biraz hızlanarak yetiş; uzun sürerse uca atla
      liveG.lagSince ||= now;
      video.playbackRate = 1.1;
      if (lat > 2 * soft && now - liveG.lagSince > 8000) {
        video.currentTime = liveEdge();
        liveG.lagSince = 0;
        localNotify('info', 'Canlıya yetişildi', 'Geride kaldığın kısım atlandı');
      }
      liveG.okSince = 0;
      return;
    }
    liveG.lagSince = 0;
    video.playbackRate = 1;
    liveG.okSince ||= now;
    if (liveG.capH != null && now - liveG.okSince > 45000) {
      liveUncap();
      liveG.okSince = now;
      liveG.lastStep = now;
    }
  }

  function syncLoop() {
    if (!room.source || video.readyState === 0) return;
    if (room.source.live) return liveLoop();
    const s = room.state;
    const target = expectedPos();
    if (shouldPlay()) {
      const drift = video.currentTime - target;
      lastDrift = drift;
      if (Math.abs(drift) > 1.0) {
        video.currentTime = target + 0.15;
        video.playbackRate = 1;
      } else if (Math.abs(drift) > 0.12) {
        video.playbackRate = 1 - Math.max(-0.1, Math.min(0.1, drift * 0.5));
      } else video.playbackRate = 1;
      if (video.paused) {
        video.play().then(() => { autoplayBlocked = false; renderState(); }).catch((err) => {
          if (err.name === 'NotAllowedError' && !autoplayBlocked) {
            autoplayBlocked = true;
            video.muted = true;
            video.play().catch(() => {});
            localNotify('warn', 'Tarayıcın sesli otomatik oynatmaya izin vermedi', 'Video sessiz başladı; sesi açmak için hoparlör düğmesine bas');
            reportEvent('debug', 'otomatik oynatma engellendi', 'sessiz başlatıldı');
            renderState();
          }
        });
      }
    } else {
      lastDrift = video.currentTime - s.position;
      if (!video.paused) video.pause();
      video.playbackRate = 1;
      if (Math.abs(video.currentTime - s.position) > 0.08 && !video.seeking) video.currentTime = s.position;
    }
    if (shouldPlay() && video.readyState < 3 && !video.ended) stalledSince ||= Date.now();
    else stalledSince = null;
  }
  setInterval(syncLoop, 250);

  function bufferedAhead() {
    const t = video.currentTime;
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= t + 0.3 && video.buffered.end(i) > t) return video.buffered.end(i) - t;
    }
    return 0;
  }
  function sendStatus() {
    if (!me) return;
    const ahead = bufferedAhead();
    const dur = video.duration;
    const lvl = hls ? hls.levels[hls.currentLevel] : null;
    const eff = effective();
    let dropped = 0;
    try { dropped = video.getVideoPlaybackQuality?.().droppedVideoFrames || 0; } catch {}
    send({
      type: 'status',
      status: {
        currentTime: video.currentTime,
        bufferedAhead: ahead,
        bufferedToEnd: Number.isFinite(dur) && video.currentTime + ahead >= dur - 0.5,
        stalledMs: stalledSince ? Date.now() - stalledSince : 0,
        paused: video.paused,
        duration: Number.isFinite(dur) ? dur : 0,
        level: lvl ? `${lvl.height}p` : video.videoHeight ? `${video.videoHeight}p` : '',
        autoLevel: hls ? hls.autoLevelEnabled : true,
        bandwidth: hls ? Math.round(hls.bandwidthEstimate) : 0,
        drift: Math.round(lastDrift * 1000),
        rtt: clock.rtt,
        dropped,
        audio: eff.audio?.name || '',
        sub1: subName(eff.sub1) || '',
        sub2: subName(eff.sub2) || '',
        followHost: !!(me.isHost || prefs.followHost),
        muted: video.muted,
        error: lastError,
      },
    });
  }
  setInterval(sendStatus, 1000);
  ['waiting', 'playing', 'canplay', 'seeked'].forEach((ev) => video.addEventListener(ev, () => setTimeout(sendStatus, 50)));
  video.addEventListener('loadedmetadata', () => { renderState(); sendStatus(); });
  video.addEventListener('error', () => {
    const e = video.error;
    lastError = e ? `MediaError ${e.code}: ${e.message || ''}` : 'video hatası';
    localNotify('error', 'Video oynatılamadı', lastError);
    reportEvent('error', 'video hatası', lastError);
  });

  // ------------------------------------------------------------------ durum çizimi
  const ICON_PLAY = 'M7 4.5v15l13-7.5z';
  const ICON_PAUSE = 'M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z';
  function renderState() {
    const s = room.state;
    const active = room.source?.live ? !liveG.paused : s.playing || s.phase === 'preparing';
    $('playIcon').setAttribute('d', active ? ICON_PAUSE : ICON_PLAY);
    $('bigPlayIcon').setAttribute('d', active ? ICON_PAUSE : ICON_PLAY);
    $('player').classList.toggle('nosrc', !room.source);
    if (!s.playing) wake();
    $('playBtn').title = room.source?.live ? (active ? 'Durdur, yalnızca senin için (Boşluk)' : 'Oynat (Boşluk)') : active ? 'Herkes için durdur (Boşluk)' : 'Herkes için oynat (Boşluk)';
    const ov = $('overlay');
    if (s.phase === 'preparing') {
      ov.classList.remove('hidden');
      const ready = room.settings.readySeconds || 8;
      const people = (stats?.members || room.members).map((m) => {
        const a = m.status ? Math.min(m.status.bufferedAhead || 0, 99) : 0;
        const ok = !(s.waitingFor || []).includes(m.name);
        return `<span class="${ok ? 'ok' : ''}">${esc(m.name)} ${ok ? 'hazır' : `${a.toFixed(0)}/${ready} sn`}</span>`;
      });
      $('overlayBox').innerHTML = `<div class="spinner"></div><h3>Herkes hazırlanıyor</h3><p class="hint">${esc(s.reason || '')}</p><div class="waitlist">${people.join('')}</div>`;
    } else ov.classList.add('hidden');
    const muted = video.muted || video.volume === 0;
    $('volWaves').style.display = muted ? 'none' : '';
    $('muteBtn').title = muted ? 'Sesi aç (M)' : 'Sesi kapat (M)';
    renderNowbar();
  }

  function renderNowbar() {
    const src = room.source;
    if (!src) {
      $('npTitle').textContent = 'Henüz video yok';
      $('npSub').textContent = isAdmin() ? 'Video ekle düğmesiyle başla' : 'Kurucunun video eklemesi bekleniyor';
      $('facts').innerHTML = '';
      return;
    }
    $('npTitle').textContent = src.title || hostOf(src.url) || 'Video';
    const s = room.state;
    const phase = { preparing: 'Herkes hazırlanıyor', playing: 'Oynatılıyor', paused: 'Duraklatıldı', ended: 'Bitti', idle: 'Hazır', live: 'Canlı yayın, herkes kendi yerinde' }[s.phase] || '';
    $('npSub').textContent = `${phase}${s.reason && s.phase !== 'playing' && s.phase !== 'live' ? ` · ${s.reason}` : ''} · Kaynak: ${hostOf(src.url)}`;
    const lvl = hls?.levels?.[hls.currentLevel];
    const mine = lvl ? `${lvl.height}p` : video.videoHeight ? `${video.videoHeight}p` : '…';
    const drift = Math.abs(Math.round(lastDrift * 1000));
    const pf = stats?.prefetch;
    const facts = [
      { v: mine, l: hls?.autoLevelEnabled ? 'senin, otomatik' : 'senin görüntün' },
      { v: s.playing ? `${drift} ms` : '—', l: 'senkron farkı', c: s.playing ? (drift < 250 ? 'good' : 'warn') : '' },
      pf ? { v: pf.done ? 'Tamamı' : fmt(pf.aheadSec), l: 'sunucuda hazır', c: 'opt' } : null,
      { v: String(room.members.length), l: room.members.length === 1 ? 'kişi' : 'kişi izliyor', c: 'opt' },
    ].filter(Boolean);
    $('facts').innerHTML = facts.map((f) => `<div class="fact ${f.c || ''}"><b>${esc(f.v)}</b><span>${esc(f.l)}</span></div>`).join('');
  }

  function renderProgress() {
    const dur = room.source?.duration || (Number.isFinite(video.duration) ? video.duration : 0);
    const t = room.source ? (video.readyState ? video.currentTime : expectedPos()) : 0;
    $('timeText').textContent = `${fmt(t)} / ${fmt(dur)}`;
    if (room.source?.live) {
      // Canlı ucunun ~10 sn yakınındaysak "Canlı", daha gerideysek "Canlıya dön"
      const behind = liveLatency() > 10;
      const lb = $('liveBadge');
      lb.classList.toggle('behind', behind);
      lb.textContent = I18N.T(behind ? 'Canlıya dön' : 'Canlı');
    }
    if (dur > 0) {
      const p = (x) => `${Math.max(0, Math.min(100, (x / dur) * 100))}%`;
      if (!$('seek').classList.contains('drag')) $('progBar').style.width = p(t);
      if (!$('seek').classList.contains('drag')) $('knob').style.left = p(t);
      $('bufBar').style.left = p(t);
      $('bufBar').style.width = p(bufferedAhead());
      const pf = stats?.prefetch;
      if (pf) {
        $('srvBar').style.left = p(pf.position);
        $('srvBar').style.width = p(pf.aheadSec);
      }
    }
    renderSubs();
  }
  setInterval(renderProgress, 100);
  setInterval(() => { if (room.state.phase === 'preparing') renderState(); if (room.source) renderNowbar(); }, 1000);

  // Perde ışığı: videonun küçültülmüş görüntüsü oynatıcının arkasında bulanık ve doygun parlar.
  // Her karede eskinin üstüne yarı saydam çizilir; renkler yumuşakça değişir. Ortalama renk camlara da yansır.
  const glow = $('glow');
  const gctx = glow.getContext('2d', { willReadFrequently: true });
  let glowEmpty = true;
  function applyAmbient() {
    const lvl = Math.max(0, Math.min(100, prefs.ambient)) / 100;
    document.documentElement.style.setProperty('--amb', lvl.toFixed(2));
    document.body.classList.toggle('noambient', lvl === 0);
  }
  applyAmbient();
  let ambTick = 0;
  setInterval(() => {
    if (!prefs.ambient || document.hidden) return;
    if (!room.source || video.readyState < 2) {
      if (!glowEmpty) { gctx.clearRect(0, 0, glow.width, glow.height); glowEmpty = true; }
      return;
    }
    try {
      gctx.globalAlpha = glowEmpty ? 1 : 0.22;
      gctx.drawImage(video, 0, 0, glow.width, glow.height);
      glowEmpty = false;
      if (++ambTick % 6) return;
      const d = gctx.getImageData(0, 0, glow.width, glow.height).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4;
      document.documentElement.style.setProperty('--glow', `${Math.round(r / n)} ${Math.round(g / n)} ${Math.round(b / n)}`);
    } catch {}
  }, 100);

  // ------------------------------------------------------------------ kontroller
  const togglePlay = () => {
    if (!room.source) return;
    if (room.source.live) {
      // Canlıda durdurmak kişisel; durduran kendi yerinde kalır
      liveG.paused = !liveG.paused;
      if (liveG.paused) {
        liveG.follow = false;
        video.pause();
      } else video.play().catch(() => {});
      return renderState();
    }
    const s = room.state;
    send({ type: 'control', action: s.playing || s.phase === 'preparing' ? 'pause' : 'play' });
  };
  const seekTo = (pos) => {
    const dur = room.source?.duration || video.duration || 0;
    if (room.source?.live) {
      // Canlıda atlamak kişisel; ucun yakınına atlayan yeniden canlıyı takip eder
      const edge = liveEdge();
      const p = Math.max(0, Math.min(pos, edge));
      liveG.follow = edge - p < 10;
      video.currentTime = p;
      return;
    }
    send({ type: 'control', action: 'seek', position: Math.max(0, Math.min(pos, dur ? dur - 0.5 : pos)) });
  };
  $('liveBadge').onclick = () => room.source?.live && goLive();
  $('playBtn').onclick = togglePlay;
  const curPos = () => (room.source?.live ? video.currentTime : expectedPos());
  $('back10').onclick = () => seekTo(curPos() - 10);
  $('fwd10').onclick = () => seekTo(curPos() + 10);
  const seekEl = $('seek');
  const posFromEvent = (e) => {
    const r = seekEl.getBoundingClientRect();
    const dur = room.source?.duration || video.duration || 0;
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur;
  };
  // Sürükleyerek atlama (fare, dokunma, kalem)
  let seekDrag = false;
  const seekTip = (e) => {
    const h = $('seekHover');
    h.classList.remove('hidden');
    h.textContent = fmt(posFromEvent(e));
    h.style.left = `${Math.max(0, Math.min(e.clientX - seekEl.getBoundingClientRect().left, seekEl.clientWidth))}px`;
  };
  seekEl.addEventListener('pointerdown', (e) => {
    if (!room.source) return;
    seekDrag = true;
    seekEl.setPointerCapture(e.pointerId);
    seekEl.classList.add('drag');
    seekTip(e);
    wake();
  });
  seekEl.addEventListener('pointermove', (e) => {
    if (seekDrag || e.pointerType === 'mouse') seekTip(e);
    if (seekDrag) {
      const dur = room.source?.duration || video.duration || 0;
      if (dur) $('progBar').style.width = $('knob').style.left = `${(posFromEvent(e) / dur) * 100}%`;
      wake();
    }
  });
  const endSeek = (e, commit) => {
    if (!seekDrag) return;
    seekDrag = false;
    seekEl.classList.remove('drag');
    if (commit) seekTo(posFromEvent(e));
    if (e.pointerType !== 'mouse') $('seekHover').classList.add('hidden');
  };
  seekEl.addEventListener('pointerup', (e) => endSeek(e, true));
  seekEl.addEventListener('pointercancel', (e) => endSeek(e, false));
  seekEl.onmouseleave = () => { if (!seekDrag) $('seekHover').classList.add('hidden'); };
  $('muteBtn').onclick = () => { video.muted = !video.muted; if (!video.muted && video.volume === 0) video.volume = 1; $('vol').value = video.muted ? 0 : video.volume; renderState(); };
  $('vol').oninput = (e) => { video.volume = Number(e.target.value); video.muted = video.volume === 0; renderState(); };
  $('fsBtn').onclick = () => toggleFs();
  $('bigPlay').onclick = () => { togglePlay(); wake(); };

  // ---- oynatıcı yüzeyi: fare ile tık = oynat/durdur, çift tık = tam ekran;
  // dokunmada tek dokunuş = kontrolleri göster/gizle, kenarlara çift dokunuş = 10 sn atla
  const player = $('player');
  const tz = $('tapzone');
  const coarse = matchMedia('(pointer: coarse)');
  const markTouch = (on) => player.classList.toggle('touch', on);
  markTouch(coarse.matches);
  let lastPointer = coarse.matches ? 'touch' : 'mouse';
  player.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType; markTouch(e.pointerType !== 'mouse'); }, true);
  player.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') wake(); });
  tz.addEventListener('click', () => { if (lastPointer === 'mouse') { togglePlay(); wake(); } });
  tz.addEventListener('dblclick', () => { if (lastPointer === 'mouse') toggleFs(); });
  let lastTapAt = 0, lastTapSide = 0, tapTimer = null, pendingSkip = 0, skipTimer = null;
  const showSkip = (side) => {
    const fx = side < 0 ? $('fxBack') : $('fxFwd');
    fx.querySelector('span').textContent = `${pendingSkip > 0 ? '+' : '−'}${Math.abs(pendingSkip)} sn`;
    fx.classList.remove('show');
    void fx.offsetWidth; // animasyonu yeniden başlat
    fx.classList.add('show');
  };
  tz.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse') return;
    const r = tz.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const side = x < 0.35 ? -1 : x > 0.65 ? 1 : 0;
    const now = performance.now();
    if (room.source && side && side === lastTapSide && now - lastTapAt < 320) {
      // Çift (ya da art arda) dokunuş: atlamaları biriktirip tek seferde gönder
      clearTimeout(tapTimer);
      tapTimer = null;
      if (Math.sign(pendingSkip) !== side) pendingSkip = 0;
      pendingSkip += side * 10;
      showSkip(side);
      lastTapAt = now;
      clearTimeout(skipTimer);
      skipTimer = setTimeout(() => { seekTo(curPos() + pendingSkip); pendingSkip = 0; }, 550);
      return;
    }
    lastTapAt = now;
    lastTapSide = side;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      tapTimer = null;
      if (!$('fsChatForm').classList.contains('hidden') && !$('fsChatInput').value) return closeFsChat();
      if (player.classList.contains('idle')) wake();
      else if (room.state.playing) player.classList.add('idle');
    }, side ? 280 : 0);
  });

  // ---- tam ekran: destekleyen tarayıcıda gerçek tam ekran, iPhone/iPad'de sayfa içi tam ekran
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  const inFs = () => !!fsElement() || player.classList.contains('pseudo-fs');
  function setPseudoFs(on) {
    player.classList.toggle('pseudo-fs', on);
    document.body.classList.toggle('noscroll', on);
    onFsChange();
  }
  async function toggleFs() {
    if (inFs()) {
      if (player.classList.contains('pseudo-fs')) setPseudoFs(false);
      else (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      return;
    }
    const req = player.requestFullscreen || player.webkitRequestFullscreen;
    if (req && !isIOS) {
      try {
        await req.call(player, { navigationUI: 'hide' });
        screen.orientation?.lock?.('landscape').catch(() => {});
        return;
      } catch {}
    }
    setPseudoFs(true);
  }
  function onFsChange() {
    const on = inFs();
    player.classList.toggle('fs', on);
    $('fsBtn').title = on ? 'Tam ekrandan çık (F)' : 'Tam ekran (F)';
    if (!on) closeFsChat();
    wake();
  }
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);

  // ---- tam ekran sohbet: sağ altta akan mesajlar (20 sn sonra kaybolur) ve oynatıcı içinden yazma
  const FS_CHAT_TTL = 20000;
  function fsChatPush(html, cls = '') {
    const box = $('fsChat');
    const el = document.createElement('div');
    el.className = `fsmsg ${cls}`;
    el.innerHTML = html;
    box.appendChild(el);
    while (box.children.length > 8) box.firstChild.remove();
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 700);
    }, FS_CHAT_TTL);
  }
  function openFsChat() {
    $('fsChatForm').classList.remove('hidden');
    player.classList.add('chatting');
    $('fsChatInput').focus();
  }
  function closeFsChat() {
    $('fsChatForm').classList.add('hidden');
    player.classList.remove('chatting');
    $('fsChatInput').blur();
  }
  $('chatBtn').onclick = () => ($('fsChatForm').classList.contains('hidden') ? openFsChat() : closeFsChat());
  $('fsChatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('fsChatInput').value.trim();
    if (text) send({ type: 'chat', text });
    $('fsChatInput').value = '';
  });
  $('fsChatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFsChat(); }
  });
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || document.activeElement?.id === 'shot') return;
    if (document.querySelector('dialog[open]')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft') seekTo(curPos() - 10);
    else if (e.key === 'ArrowRight') seekTo(curPos() + 10);
    else if (e.key === 'f') toggleFs();
    else if (e.key === 'm') $('muteBtn').click();
    else if (e.key === 'Escape' && player.classList.contains('pseudo-fs')) setPseudoFs(false);
    else if ((e.key === 'Enter' || e.key === 'c') && inFs()) { e.preventDefault(); openFsChat(); }
  });
  let idleTimer;
  function wake() {
    const p = $('player');
    p.classList.remove('idle');
    clearTimeout(idleTimer);
    // Duraklatılmışken, menü açıkken ya da sürüklerken kontroller açık kalır
    const hide = () => {
      if (!room.state.playing || !$('avMenu').classList.contains('hidden') || !$('qMenu').classList.contains('hidden') || p.querySelector('.seek.drag')) return wake();
      p.classList.add('idle');
    };
    idleTimer = setTimeout(hide, p.classList.contains('touch') ? 3500 : 2500);
  }
  $('player').addEventListener('focusin', wake);

  // ------------------------------------------------------------------ yan panel
  let currentTab = 'chat';
  $('tabs').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    currentTab = b.dataset.tab;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== currentTab));
    if (currentTab === 'log') { unreadLog = 0; $('logCnt').classList.add('hidden'); }
    if (currentTab === 'chat') { unreadChat = 0; $('chatCnt').classList.add('hidden'); $('chatInput').focus(); }
  };
  $('showDebug').onchange = (e) => document.querySelectorAll('#logList .item[data-level=debug]').forEach((el) => el.classList.toggle('hidden', !e.target.checked));
  $('clearLog').onclick = () => ($('logList').innerHTML = '');

  function renderMembers() {
    const ready = room.settings.readySeconds || 8;
    const ms = room.members;
    $('memberCnt').textContent = ms.length;
    const shown = ms.slice(0, 5);
    $('avatars').innerHTML = shown.map((m) => avatar(m.name).replace('class="av ', `title="${esc(m.name)}" class="av `)).join('') + (ms.length > 5 ? `<span class="av more">+${ms.length - 5}</span>` : '');
    $('membersPane').innerHTML = ms
      .map((m) => {
        const st = m.status;
        const ahead = st?.bufferedAhead || 0;
        const state = !st ? 'Bağlanıyor' : st.error ? `Hata: ${st.error}` : st.stalledMs > 500 ? 'Arabelleğe alıyor' : st.paused ? 'Duraklatıldı' : 'İzliyor';
        const rows = st
          ? [
              ['Görüntü', st.level ? `${st.level}${st.autoLevel ? ' · otomatik' : ''}` : '—'],
              ['Tampon', `${ahead.toFixed(1)} sn`],
              ['Senkron', `${st.drift ?? 0} ms`],
              ['Gecikme', `${st.rtt ?? '?'} ms`],
              st.bandwidth ? ['Hız', `${(st.bandwidth / 1e6).toFixed(1)} Mbit/s`] : null,
              ['Ses', st.audio || 'varsayılan'],
              ['Altyazı', st.sub1 ? `${st.sub1}${st.sub2 ? ' + ' + st.sub2 : ''}` : 'kapalı'],
            ].filter(Boolean)
          : [];
        return `<div class="member">${avatar(m.name)}
          <div><div class="name"><span translate="no">${esc(m.name)}</span>${m.isHost ? '<span class="tag host">Kurucu</span>' : ''}${m.id === me?.id ? '<span class="tag">Sen</span>' : ''}${st && !st.followHost ? '<span class="tag">kendi ayarı</span>' : ''}${st?.muted ? '<span class="tag">sessiz</span>' : ''}</div>
          <div class="state">${esc(state)}</div>
          ${rows.length ? `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
          <div class="bar"><div style="width:${Math.min(100, (ahead / ready) * 100)}%;background:${ahead >= ready ? 'var(--mint)' : 'var(--accent)'}"></div></div></div></div>`;
      })
      .join('');
  }

  function renderStats() {
    if (!$('statsModal').open || !stats) return;
    const c = stats.cache, pf = stats.prefetch, up = stats.upstream, src = room.source;
    const pct = (c.bytes / c.maxBytes) * 100;
    const dl = (rows) => `<dl>${rows.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
    const lvl = hls?.levels?.[hls.currentLevel];
    let q = {};
    try { q = video.getVideoPlaybackQuality?.() || {}; } catch {}
    $('statsPane').innerHTML = `
      <section><h3>Sunucu tamponu</h3>
        <div class="meter"><div style="width:${pct}%"></div></div>
        ${dl([['Dolu', `${mb(c.bytes)} / ${mb(c.maxBytes)}`], ['Parça', `${c.entries} · ${c.inflight} iniyor`], ['İsabet / ıska', `${c.hits} / ${c.misses}`], ['Atılan', c.evictions], ['Odaya gönderilen', mb(stats.served)]])}
        ${pf ? `<h3>Ön-yükleme</h3>${dl([
          ['Durum', pf.done ? 'Sona kadar hazır' : pf.budgetFull ? 'Tampon dolu, izledikçe ilerliyor' : pf.running ? 'İndiriliyor' : 'Beklemede'],
          ['Oda konumu', fmt(pf.position)], ['İleride hazır', `${fmt(pf.aheadSec)} (${mb(pf.aheadBytes)})`],
          ['Segment', `${pf.cachedSegs} / ${pf.totalSegs}`], ['Hız', `${((pf.rateBps * 8) / 1e6).toFixed(1)} Mbit/s`], ['İndirilen / hata', `${pf.fetched} / ${pf.failed}`],
        ])}` : ''}
      </section>
      <section>
        ${src ? `<h3>Video</h3>${dl([
          ['Tür', src.kind === 'hls' ? `HLS akışı${src.live ? ', canlı' : ''}` : 'Video dosyası'], ['Süre', fmt(src.duration)],
          ['Çözünürlükler', src.variants.map((v) => `${v.height || '?'}p`).join(', ')], ['Ön-yüklenen', esc(src.best)],
          ['Ses', esc(src.audios.map((a) => a.name).join(', ') || '—')], ['Altyazı', esc(src.subtitles.map((s) => s.name).join(', ') || '—')],
        ])}` : ''}
        <h3>Kaynak sunucu</h3>${dl([['İstek', up.requests], ['İndirilen', mb(up.bytes)], ['Hata', up.errors], up.lastError ? ['Son hata', esc(up.lastError)] : null])}
        <h3>Bu cihaz</h3>${dl([
          ['Görüntü', `${lvl ? lvl.height + 'p' : video.videoHeight ? video.videoHeight + 'p' : '—'}${hls?.autoLevelEnabled ? ' · otomatik' : ''}`],
          ['Tampon', `${bufferedAhead().toFixed(1)} sn · hedef ${prefs.clientBuf} sn`],
          ['Bant tahmini', hls ? `${(hls.bandwidthEstimate / 1e6).toFixed(1)} Mbit/s` : '—'],
          ['Senkron', `${Math.round(lastDrift * 1000)} ms · hız ×${video.playbackRate.toFixed(2)}`],
          ['Saat farkı', `${Math.round(clock.offset)} ms · gecikme ${clock.rtt} ms`],
          ['Düşen kare', `${q.droppedVideoFrames ?? '—'} / ${q.totalVideoFrames ?? '—'}`],
        ])}
      </section>`;
  }

  // ------------------------------------------------------------------ sohbet
  let lastChatAuthor = null;
  let lastChatTs = 0;
  function renderChatEmpty() {
    const list = $('chatList');
    const has = list.querySelector('.msg, .sysmsg');
    list.querySelector('.chatempty')?.remove();
    if (!has) list.insertAdjacentHTML('beforeend', '<p class="chatempty">Sohbet burada. Birini davet etmek için üstten bağlantıyı kopyala.</p>');
  }
  function stickToBottom(fn) {
    const list = $('chatList');
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    fn();
    if (atBottom) list.scrollTop = list.scrollHeight;
  }
  function addChat(c, silent) {
    stickToBottom(() => {
      $('chatList').querySelector('.chatempty')?.remove();
      const cont = lastChatAuthor === c.name && c.ts - lastChatTs < 120000;
      lastChatAuthor = c.name;
      lastChatTs = c.ts;
      const el = document.createElement('div');
      el.className = `msg${cont ? ' cont' : ''}${c.name === myName ? ' mine' : ''}`;
      const time = new Date(c.ts).toLocaleTimeString(I18N.locale, { hour: '2-digit', minute: '2-digit' });
      el.innerHTML = `${avatar(c.name)}<div>${cont ? '' : `<div class="who"><b translate="no" style="color:${colorFor(c.name)}">${esc(c.name)}</b><time>${time}</time></div>`}<div class="txt" translate="no">${esc(c.text)}</div></div>`;
      $('chatList').appendChild(el);
    });
    if (!silent) fsChatPush(`<span translate="no"><b style="color:${colorFor(c.name)}">${esc(c.name)}</b> ${esc(c.text)}</span>`, c.name === myName ? 'mine' : '');
    if (!silent && currentTab !== 'chat') {
      unreadChat++;
      $('chatCnt').textContent = unreadChat;
      $('chatCnt').classList.remove('hidden');
      toast('info', c.name, c.text, true);
    }
  }
  function addSys(item, silent) {
    const title = item.title.replace(/^[▶⏸⏩]\s*/u, '');
    stickToBottom(() => {
      $('chatList').querySelector('.chatempty')?.remove();
      lastChatAuthor = null;
      const time = new Date(item.ts).toLocaleTimeString(I18N.locale, { hour: '2-digit', minute: '2-digit' });
      const el = document.createElement('div');
      el.className = 'sysmsg';
      el.innerHTML = `<b>${esc(title)}</b>${item.detail ? `, ${esc(item.detail)}` : ''} <span>${time}</span>`;
      $('chatList').appendChild(el);
    });
    if (!silent) fsChatPush(`<span>${esc(title)}</span>${item.detail ? `<span>, ${esc(item.detail)}</span>` : ''}`, 'sys');
  }
  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('chatInput').value.trim();
    if (text) send({ type: 'chat', text });
    $('chatInput').value = '';
  });

  // ------------------------------------------------------------------ ayarlar
  function renderSettings() {
    const s = room.settings || {};
    $('setWait').checked = !!s.waitForAll;
    $('setReady').value = s.readySeconds ?? 8;
    $('setMaxWait').value = s.maxWaitSeconds ?? 25;
    $('setStall').checked = !!s.pauseOnStall;
    $('setName').value = myName;
    $('setToasts').value = prefs.toasts;
    $('setLang').value = I18N.lang;
    $('setDesktop').checked = prefs.desktop;
    $('setClientBuf').value = prefs.clientBuf;
    $('setAmbient').value = prefs.ambient;
    $('ambVal').textContent = prefs.ambient ? `%${prefs.ambient}` : 'kapalı';
  }
  const pushSettings = () =>
    send({ type: 'settings', settings: { waitForAll: $('setWait').checked, readySeconds: Number($('setReady').value), maxWaitSeconds: Number($('setMaxWait').value), pauseOnStall: $('setStall').checked } });
  ['setWait', 'setReady', 'setMaxWait', 'setStall'].forEach((id) => ($(id).onchange = pushSettings));
  $('setName').onchange = (e) => {
    myName = e.target.value.trim().slice(0, 24) || 'Misafir';
    localStorage.setItem('w2g-name', myName);
    ws?.close(); // yeniden bağlanınca yeni adla katılır
  };
  $('setToasts').onchange = (e) => { prefs.toasts = e.target.value; savePrefs(); };
  // Firefox/Zen için imzalı eklenti yayınlandıysa kalıcı kurulum bağlantısını göster
  fetch('/ext/firefox-updates.json').then((r) => r.json()).then((j) => {
    if (Object.values(j.addons || {})[0]?.updates?.length) $('xpiRow').classList.remove('hidden');
  }).catch(() => {});
  $('setLang').onchange = (e) => I18N.setLang(e.target.value);
  $('setDesktop').onchange = async (e) => {
    prefs.desktop = e.target.checked;
    if (prefs.desktop && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    savePrefs();
  };
  $('setClientBuf').onchange = (e) => {
    prefs.clientBuf = Math.max(30, Number(e.target.value) || 120);
    savePrefs();
    if (hls) { hls.config.maxBufferLength = prefs.clientBuf; hls.config.maxMaxBufferLength = Math.max(prefs.clientBuf * 2, 300); }
  };
  $('setAmbient').oninput = (e) => {
    prefs.ambient = Number(e.target.value);
    $('ambVal').textContent = prefs.ambient ? `%${prefs.ambient}` : 'kapalı';
    savePrefs();
    applyAmbient();
  };

  connect();
})();
