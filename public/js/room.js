/* global Hls, W2GSubs */
(() => {
  const $ = (id) => document.getElementById(id);
  const roomId = location.pathname.split('/').pop();
  const hostToken = localStorage.getItem('w2g-host-' + roomId) || '';
  let clientId = sessionStorage.getItem('w2g-cid');
  if (!clientId) sessionStorage.setItem('w2g-cid', (clientId = Math.random().toString(36).slice(2)));
  let myName = localStorage.getItem('w2g-name');
  if (!myName) {
    myName = (prompt('Adın?') || 'Misafir').trim().slice(0, 24) || 'Misafir';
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
    toasts: localStorage.getItem('w2g-toasts') || 'all',
    desktop: localStorage.getItem('w2g-desktop') === '1',
    clientBuf: Number(localStorage.getItem('w2g-clientbuf') || 120),
  };
  const savePrefs = () => {
    localStorage.setItem(prefKey('follow'), prefs.followHost ? '1' : '0');
    localStorage.setItem(prefKey('audio'), JSON.stringify(prefs.audio));
    prefs.sub1 ? localStorage.setItem(prefKey('sub1'), prefs.sub1) : localStorage.removeItem(prefKey('sub1'));
    prefs.sub2 ? localStorage.setItem(prefKey('sub2'), prefs.sub2) : localStorage.removeItem(prefKey('sub2'));
    localStorage.setItem('w2g-quality', prefs.quality);
    localStorage.setItem('w2g-subsize', prefs.subSize);
    localStorage.setItem('w2g-toasts', prefs.toasts);
    localStorage.setItem('w2g-desktop', prefs.desktop ? '1' : '0');
    localStorage.setItem('w2g-clientbuf', prefs.clientBuf);
  };

  const video = $('video');
  let ws = null;
  let me = null;
  let room = { state: { playing: false, position: 0, updatedAt: 0, phase: 'idle', waitingFor: [] }, settings: {}, defaults: {}, members: [], source: null, capture: null };
  let stats = null;
  let hls = null;
  let loadedPlayUrl = null;
  let clock = { offset: 0, rtt: 0, samples: [] };
  let stalledSince = null;
  let lastError = '';
  let autoplayBlocked = false;
  const subCache = new Map(); // id -> cues | Promise
  let subCues = { sub1: null, sub2: null };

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

  // ------------------------------------------------------------------ bildirimler
  const IMPORTANT = new Set(['success', 'warn', 'error']);
  let unreadLog = 0, unreadChat = 0;
  function toast(level, title, detail) {
    if (prefs.toasts === 'none') return;
    if (level === 'debug' && !$('showDebug').checked) return;
    if (prefs.toasts === 'important' && !IMPORTANT.has(level)) return;
    const el = document.createElement('div');
    el.className = `toast lv-${level}`;
    el.innerHTML = `<div>${esc(title)}</div>${detail ? `<div class="d">${esc(detail)}</div>` : ''}`;
    const box = $('toasts');
    box.prepend(el);
    while (box.children.length > 6) box.lastChild.remove();
    const life = level === 'error' ? 9000 : level === 'warn' ? 7000 : 4500;
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, life);
    el.onclick = () => el.remove();
    if (prefs.desktop && document.hidden && IMPORTANT.has(level) && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`w2g: ${title}`, { body: detail || '', tag: 'w2g' }); } catch {}
    }
  }
  function addLog(item, silent) {
    const el = document.createElement('div');
    el.className = `item lv-${item.level}`;
    el.dataset.level = item.level;
    el.innerHTML = `<span class="t">${new Date(item.ts).toLocaleTimeString('tr-TR')}</span><b>${esc(item.title)}</b>${item.detail ? `<div class="d">${esc(item.detail)}</div>` : ''}`;
    if (item.level === 'debug' && !$('showDebug').checked) el.classList.add('hidden');
    const list = $('logList');
    list.prepend(el);
    while (list.children.length > 400) list.lastChild.remove();
    if (!silent) {
      toast(item.level, item.title, item.detail);
      if (currentTab !== 'log' && item.level !== 'debug') {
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
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => {
      reconnectDelay = 500;
      $('connDot').className = 'dot on';
      $('connText').textContent = 'bağlı';
      send({ type: 'hello', roomId, name: myName, clientId, hostToken });
      ping();
    };
    ws.onclose = () => {
      $('connDot').className = 'dot off';
      $('connText').textContent = 'bağlantı koptu';
      setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, 8000);
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  }
  function ping() {
    send({ type: 'ping', t: Date.now() });
  }
  setInterval(ping, 4000);

  function onMessage(msg) {
    switch (msg.type) {
      case 'welcome': {
        me = msg.you;
        const r = msg.room;
        room = { ...room, ...r };
        $('logList').innerHTML = '';
        r.log.forEach((it) => addLog(it, true));
        $('chatList').innerHTML = '';
        r.chat.forEach((c) => addChat(c, true));
        renderRole();
        renderSettings();
        renderMembers();
        renderCapture();
        applySource();
        renderState();
        localNotify('success', 'Odaya bağlandın', `${me.name}${me.isHost ? ' · oda kurucusu' : ''}`);
        break;
      }
      case 'pong': {
        const now = Date.now();
        const rtt = now - msg.t;
        clock.samples.push({ rtt, offset: msg.ts + rtt / 2 - now });
        if (clock.samples.length > 10) clock.samples.shift();
        const best = [...clock.samples].sort((a, b) => a.rtt - b.rtt)[0];
        clock.offset = best.offset;
        clock.rtt = rtt;
        $('syncPill').textContent = `gecikme ${rtt} ms`;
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
      case 'source':
        room.source = msg.source;
        applySource();
        break;
      case 'defaults':
        room.defaults = msg.defaults;
        applyTrackPrefs();
        renderAvMenu();
        if (!me?.isHost && prefs.followHost) localNotify('info', 'Oda varsayılanları uygulandı', describeDefaults());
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
        room.members = msg.members;
        renderMembers();
        renderStats();
        break;
      case 'chat':
        addChat(msg);
        break;
      case 'error':
        localNotify('error', 'Hata', msg.error);
        break;
    }
  }

  // ------------------------------------------------------------------ rol / başlık
  $('roomCode').textContent = roomId;
  $('copyLink').onclick = () => {
    navigator.clipboard?.writeText(location.href);
    localNotify('success', 'Bağlantı kopyalandı', location.href);
  };
  function renderRole() {
    $('roleBadge').textContent = me?.isHost ? '👑 Oda kurucusu' : isAdmin() ? 'Kurucu yok — yönetebilirsin' : `İzleyici · ${myName}`;
    $('loadbar').classList.toggle('hidden', !isAdmin());
    $('followHost').closest('label').classList.toggle('hidden', !!me?.isHost);
    $('followNote').textContent = me?.isHost
      ? 'Senin ses/altyazı seçimlerin odanın varsayılanı olur (çözünürlük hariç).'
      : 'Açıkken kurucunun ses/altyazı seçimleri sana da uygulanır. Kendin seçersen otomatik kapanır.';
    document.querySelectorAll('.settings [id^=set]').forEach((el) => {
      if (['setWait', 'setReady', 'setMaxWait', 'setStall'].includes(el.id)) el.disabled = !isAdmin();
    });
  }

  // ------------------------------------------------------------------ yükleme / yakalama
  $('loadBtn').onclick = () => {
    const url = $('urlInput').value.trim();
    if (!url) return;
    send({ type: 'load', url });
  };
  $('urlInput').onkeydown = (e) => e.key === 'Enter' && $('loadBtn').click();

  const CAP_STATUS = { starting: 'başlıyor', launching: 'tarayıcı açılıyor', loading: 'sayfa yükleniyor', searching: 'video aranıyor', analyzing: 'analiz', selected: 'kaynak seçildi', closed: 'kapalı' };
  function renderCapture() {
    const c = room.capture;
    $('captureCard').classList.toggle('hidden', !c || (c.status === 'closed' && !!room.source));
    if (!c) return;
    $('capStatus').textContent = CAP_STATUS[c.status] || c.status;
    const MODE = { xvfb: 'gerçek pencere (sanal ekran)', headful: 'görünür pencere', headless: 'başsız' };
    $('capTitle').textContent = [c.title, c.browser, MODE[c.mode]].filter(Boolean).join(' · ');
    $('capFrames').innerHTML = (c.frames || []).length
      ? c.frames
          .map((f) => `<div style="margin-bottom:6px;padding-left:${(f.depth - 1) * 12}px">${'↳'.repeat(f.depth)} <b>${esc(f.title || '(başlıksız)')}</b> <span class="badge">${f.w}×${f.h}</span>
            ${isAdmin() && c.status !== 'closed' ? `<button data-frame="${esc(f.url)}" style="padding:2px 7px;font-size:11px" title="Bu iframe'i üst sayfanın Referer'ı ile tek başına aç">Doğrudan aç</button>` : ''}
            <div class="url">${esc(f.url)}</div></div>`)
          .join('')
      : '—';
    $('capTools').querySelectorAll('button').forEach((b) => (b.disabled = !isAdmin() || c.status === 'closed'));
    if (c.status === 'closed') {
      $('shotPh').textContent = 'Tarayıcı kapalı';
      $('shotPh').classList.remove('hidden');
    }
    const rows = c.candidates.map((x) => {
      const info = [];
      if (x.isMaster) info.push(`${x.variants} çözünürlük · en yüksek ${x.maxHeight}p`);
      else if (x.kind === 'hls') info.push('tek varyant');
      if (x.audios) info.push(`${x.audios} ses`);
      if (x.subs) info.push(`${x.subs} altyazı`);
      if (x.duration) info.push(fmt(x.duration));
      if (x.size) info.push(mb(x.size));
      if (x.live) info.push('CANLI');
      if (x.note) info.push(`⚠ ${x.note}`);
      const sel = c.selectedId === x.id;
      return `<tr class="${sel ? 'sel' : ''}"><td><b>${x.kind.toUpperCase()}</b>${x.strong ? ' ★' : ''}</td><td>${esc(info.join(' · '))}<div class="url">${esc(x.url)}</div></td><td>${Math.round(x.score)}</td><td>${sel ? '✓' : isAdmin() ? `<button data-cand="${x.id}" style="padding:3px 8px;font-size:11px">Seç</button>` : ''}</td></tr>`;
    });
    $('candBody').innerHTML = rows.join('') || '<tr><td colspan="4" class="muted">Henüz aday yok — oynatıcıyı başlatmayı deniyorum…</td></tr>';
    $('capSubs').innerHTML = c.subtitles.length ? c.subtitles.map((s) => `${esc(s.name)} <span class="badge">${esc(s.lang || '?')}</span> ${s.cues} satır`).join('<br>') : '—';
  }
  $('capFrames').onclick = (e) => {
    const url = e.target.dataset?.frame;
    if (url) send({ type: 'capture-input', event: { type: 'open-frame', url } });
  };
  $('candBody').onclick = (e) => {
    const id = e.target.dataset?.cand;
    if (id) send({ type: 'capture-select', id });
  };
  $('shot').onclick = (e) => {
    if (!isAdmin() || room.capture?.status === 'closed') return;
    const img = $('shotImg');
    const r = img.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    send({ type: 'capture-input', event: { type: 'click', x, y } });
    const rip = document.createElement('div');
    rip.className = 'ripple';
    rip.style.left = `${x * 100}%`;
    rip.style.top = `${y * 100}%`;
    $('shot').appendChild(rip);
    setTimeout(() => rip.remove(), 700);
  };
  $('capTools').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'capClose') return send({ type: 'capture-close' });
    if (b.dataset.key) send({ type: 'capture-input', event: { type: 'key', key: b.dataset.key } });
    if (b.dataset.ev) send({ type: 'capture-input', event: { type: b.dataset.ev } });
  };

  // ------------------------------------------------------------------ oynatıcı
  function applySource() {
    const src = room.source;
    $('empty').classList.toggle('hidden', !!src);
    $('liveBadge').classList.toggle('hidden', !src?.live);
    if (!src) return;
    if (src.playUrl !== loadedPlayUrl) loadPlayer(src);
    renderAvMenu();
    applyTrackPrefs();
  }

  function loadPlayer(src) {
    loadedPlayUrl = src.playUrl;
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
      });
      hls.on(Hls.Events.MANIFEST_PARSED, (e, d) => {
        buildQualityMenu();
        localNotify('info', 'Oynatıcı hazır', `${d.levels.length} çözünürlük: ${d.levels.map((l) => l.height + 'p').join(', ')}`);
        applyQualityPref();
        applyTrackPrefs();
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (e, d) => {
        const l = hls.levels[d.level];
        updateQualityLabel();
        localNotify('debug', `Çözünürlük: ${l?.height}p`, `${hls.autoLevelEnabled ? 'otomatik' : 'elle'} · ${(l?.bitrate / 1e6).toFixed(1)} Mbps`);
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => { renderAvMenu(); applyTrackPrefs(); });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (e, d) => {
        const t = hls.audioTracks[d.id];
        localNotify('info', 'Ses parçası değişti', t ? `${t.name} ${t.lang || ''}` : '');
      });
      hls.on(Hls.Events.ERROR, (e, d) => {
        const desc = `${d.type}/${d.details}${d.response?.code ? ' HTTP ' + d.response.code : ''}`;
        if (!d.fatal) {
          localNotify('debug', 'Oynatıcı uyarısı', desc);
          return;
        }
        lastError = desc;
        localNotify('error', 'Oynatıcı hatası (kurtarılıyor)', desc);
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
      localNotify('info', 'Oynatıcı hazır', src.kind === 'hls' ? 'Yerel HLS (Safari)' : 'Doğrudan dosya');
    }
    loadSubs();
  }

  // Çözünürlük
  function buildQualityMenu() {
    const sel = $('quality');
    sel.innerHTML = '<option value="auto">Otomatik</option>';
    if (!hls) {
      sel.innerHTML += `<option disabled>${room.source?.kind === 'file' ? 'Tek dosya' : 'Yerel'}</option>`;
      return;
    }
    hls.levels
      .map((l, i) => ({ l, i }))
      .sort((a, b) => b.l.height - a.l.height || b.l.bitrate - a.l.bitrate)
      .forEach(({ l, i }) => {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = `${l.height}p · ${(l.bitrate / 1e6).toFixed(1)} Mbps`;
        sel.appendChild(o);
      });
  }
  function applyQualityPref() {
    if (!hls) return;
    if (prefs.quality === 'auto') {
      hls.currentLevel = -1;
      $('quality').value = 'auto';
    } else {
      const h = Number(prefs.quality);
      let idx = hls.levels.findIndex((l) => l.height === h);
      if (idx < 0) idx = -1;
      hls.currentLevel = idx;
      $('quality').value = idx < 0 ? 'auto' : String(idx);
    }
    updateQualityLabel();
  }
  function updateQualityLabel() {
    if (!hls) return;
    const o = $('quality').querySelector('option[value=auto]');
    const cur = hls.levels[hls.currentLevel];
    o.textContent = hls.autoLevelEnabled && cur ? `Otomatik (${cur.height}p)` : 'Otomatik';
  }
  $('quality').onchange = (e) => {
    const v = e.target.value;
    if (v === 'auto') prefs.quality = 'auto';
    else prefs.quality = String(hls.levels[Number(v)].height);
    savePrefs();
    applyQualityPref();
    localNotify('info', 'Çözünürlük tercihi', v === 'auto' ? 'Otomatik (bağlantına göre)' : `${prefs.quality}p (yalnızca senin için)`);
  };

  // Ses ve altyazı
  const effective = () => {
    const d = room.defaults || {};
    if (me?.isHost || prefs.followHost) return { audio: d.audio, sub1: d.sub1, sub2: d.sub2 };
    return { audio: prefs.audio, sub1: prefs.sub1, sub2: prefs.sub2 };
  };
  const subName = (id) => room.source?.subtitles.find((s) => s.id === id)?.name;
  const describeDefaults = () => {
    const d = room.defaults || {};
    return `Ses: ${d.audio?.name || 'varsayılan'} · Altyazı: ${subName(d.sub1) || 'kapalı'}${d.sub2 ? ' + ' + subName(d.sub2) : ''}`;
  };

  function renderAvMenu() {
    const src = room.source;
    const eff = effective();
    $('followHost').checked = prefs.followHost;
    const audios = hls?.audioTracks?.length ? hls.audioTracks.map((t) => ({ name: t.name, lang: t.lang })) : src?.audios || [];
    $('audioSel').innerHTML = audios.length
      ? audios.map((a, i) => `<option value="${i}">${esc(a.name)}${a.lang ? ` (${esc(a.lang)})` : ''}</option>`).join('')
      : '<option>Tek ses parçası</option>';
    const ai = audios.findIndex((a) => eff.audio && a.name === eff.audio.name && (a.lang || '') === (eff.audio.lang || ''));
    if (ai >= 0) $('audioSel').value = String(ai);
    $('audioSel').disabled = audios.length < 2;
    const subOpts = (src?.subtitles || []).map((s) => `<option value="${s.id}">${esc(s.name)}${s.lang ? ` [${esc(s.lang)}]` : ''}${s.ready ? '' : ' …'}</option>`).join('');
    $('sub1Sel').innerHTML = `<option value="">Kapalı</option>${subOpts}`;
    $('sub2Sel').innerHTML = `<option value="">Kapalı</option>${subOpts}`;
    $('sub1Sel').value = eff.sub1 || '';
    $('sub2Sel').value = eff.sub2 || '';
  }

  function applyTrackPrefs() {
    const eff = effective();
    // ses
    if (hls?.audioTracks?.length && eff.audio) {
      const idx = hls.audioTracks.findIndex((t) => t.name === eff.audio.name && (t.lang || '') === (eff.audio.lang || ''));
      if (idx >= 0 && hls.audioTrack !== idx) hls.audioTrack = idx;
    }
    // altyazı
    loadSubs();
  }

  function onAvChange(kind) {
    const audios = hls?.audioTracks?.length ? hls.audioTracks : room.source?.audios || [];
    const sel = {
      audio: audios[Number($('audioSel').value)] ? { name: audios[Number($('audioSel').value)].name, lang: audios[Number($('audioSel').value)].lang || '' } : null,
      sub1: $('sub1Sel').value || null,
      sub2: $('sub2Sel').value || null,
    };
    if (me?.isHost) {
      send({ type: 'defaults', defaults: { [kind]: sel[kind] } });
      room.defaults = { ...room.defaults, [kind]: sel[kind] };
    } else {
      if (prefs.followHost) {
        // İlk kişisel seçimde mevcut varsayılanları devral
        const d = room.defaults || {};
        prefs.audio = d.audio; prefs.sub1 = d.sub1; prefs.sub2 = d.sub2;
        prefs.followHost = false;
        localNotify('info', 'Kişisel seçim moduna geçtin', 'Oda varsayılanları artık sana uygulanmıyor (kutucukla geri açabilirsin)');
      }
      prefs[kind] = sel[kind];
      savePrefs();
    }
    renderAvMenu();
    applyTrackPrefs();
  }
  $('audioSel').onchange = () => onAvChange('audio');
  $('sub1Sel').onchange = () => onAvChange('sub1');
  $('sub2Sel').onchange = () => onAvChange('sub2');
  $('followHost').onchange = (e) => {
    prefs.followHost = e.target.checked;
    savePrefs();
    renderAvMenu();
    applyTrackPrefs();
    localNotify('info', prefs.followHost ? 'Oda varsayılanları açık' : 'Kişisel ses/altyazı', prefs.followHost ? describeDefaults() : 'Kendi seçimlerin geçerli');
  };
  $('avBtn').onclick = (e) => { e.stopPropagation(); $('avMenu').classList.toggle('hidden'); renderAvMenu(); };
  document.addEventListener('click', (e) => {
    if (!$('avMenu').contains(e.target) && e.target !== $('avBtn')) $('avMenu').classList.add('hidden');
  });
  $('subOffset').oninput = (e) => { prefs.subOffset = Number(e.target.value); $('offVal').textContent = `${prefs.subOffset.toFixed(1)} sn`; };
  $('subSize').value = prefs.subSize;
  $('subs').style.setProperty('--subsize', prefs.subSize + 'px');
  $('subSize').oninput = (e) => { prefs.subSize = Number(e.target.value); $('subs').style.setProperty('--subsize', prefs.subSize + 'px'); savePrefs(); };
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
    if (c && !(c instanceof Promise)) return c;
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
  let lastSubHtml = ['', ''];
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
  function shouldPlay() {
    const s = room.state;
    return s.playing && serverNow() >= s.updatedAt;
  }
  let lastDrift = 0;
  function syncLoop() {
    if (!room.source || video.readyState === 0) return;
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
            localNotify('warn', 'Tarayıcı sesli otomatik oynatmayı engelledi', 'Video sessiz başlatıldı — sesi açmak için 🔇 düğmesine bas');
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
    // takılma tespiti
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
    localNotify('error', 'Video öğesi hatası', lastError);
    reportEvent('error', 'video hatası', lastError);
  });

  // ------------------------------------------------------------------ durum çizimi
  function renderState() {
    const s = room.state;
    const active = s.playing || s.phase === 'preparing';
    $('playBtn').textContent = active ? '⏸' : '▶';
    $('playBtn').title = active ? 'Herkes için durdur (Boşluk)' : 'Herkes için oynat (Boşluk)';
    const ov = $('overlay');
    if (s.phase === 'preparing') {
      ov.classList.remove('hidden');
      const others = (stats?.members || room.members).map((m) => {
        const st = m.status;
        const a = st ? Math.min(st.bufferedAhead || 0, 99).toFixed(1) : '?';
        const ok = s.waitingFor && !s.waitingFor.includes(m.name);
        return `<span class="pill">${ok ? '✅' : '⏳'} ${esc(m.name)} ${a}/${room.settings.readySeconds || 8} sn</span>`;
      });
      $('overlayBox').innerHTML = `<div class="spinner"></div><h3>Herkesin hazır olması bekleniyor</h3><div class="muted">${esc(s.reason || '')}</div><div class="waitlist">${others.join('')}</div>`;
    } else if (autoplayBlocked && video.muted) {
      ov.classList.add('hidden');
    } else {
      ov.classList.add('hidden');
    }
    $('muteBtn').textContent = video.muted || video.volume === 0 ? '🔇' : '🔊';
  }

  function renderProgress() {
    const dur = room.source?.duration || (Number.isFinite(video.duration) ? video.duration : 0);
    const t = room.source ? (video.readyState ? video.currentTime : expectedPos()) : 0;
    $('timeText').textContent = `${fmt(t)} / ${fmt(dur)}`;
    if (dur > 0) {
      $('progBar').style.width = `${(t / dur) * 100}%`;
      $('knob').style.left = `${(t / dur) * 100}%`;
      const ahead = bufferedAhead();
      $('bufBar').style.left = `${(t / dur) * 100}%`;
      $('bufBar').style.width = `${(ahead / dur) * 100}%`;
      const pf = stats?.prefetch;
      if (pf) {
        $('srvBar').style.left = `${(pf.position / dur) * 100}%`;
        $('srvBar').style.width = `${(pf.aheadSec / dur) * 100}%`;
      }
    }
    renderSubs();
    if (room.state.phase === 'preparing' && Math.random() < 0.1) renderState();
  }
  setInterval(renderProgress, 100);

  // ------------------------------------------------------------------ kontroller
  const togglePlay = () => {
    if (!room.source) return;
    const s = room.state;
    if (s.playing || s.phase === 'preparing') send({ type: 'control', action: 'pause' });
    else send({ type: 'control', action: 'play' });
  };
  const seekTo = (pos) => {
    const dur = room.source?.duration || video.duration || 0;
    send({ type: 'control', action: 'seek', position: Math.max(0, Math.min(pos, dur ? dur - 0.5 : pos)) });
  };
  $('playBtn').onclick = togglePlay;
  $('back10').onclick = () => seekTo(expectedPos() - 10);
  $('fwd10').onclick = () => seekTo(expectedPos() + 10);
  video.addEventListener('click', togglePlay);
  const seekEl = $('seek');
  const posFromEvent = (e) => {
    const r = seekEl.getBoundingClientRect();
    const dur = room.source?.duration || video.duration || 0;
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur;
  };
  seekEl.onclick = (e) => seekTo(posFromEvent(e));
  seekEl.onmousemove = (e) => {
    const h = $('seekHover');
    h.classList.remove('hidden');
    h.textContent = fmt(posFromEvent(e));
    h.style.left = `${e.clientX - seekEl.getBoundingClientRect().left}px`;
  };
  seekEl.onmouseleave = () => $('seekHover').classList.add('hidden');
  $('muteBtn').onclick = () => { video.muted = !video.muted; if (!video.muted && video.volume === 0) video.volume = 1; renderState(); };
  $('vol').oninput = (e) => { video.volume = Number(e.target.value); video.muted = video.volume === 0; renderState(); };
  $('fsBtn').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('player').requestFullscreen());
  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft') seekTo(expectedPos() - 10);
    else if (e.key === 'ArrowRight') seekTo(expectedPos() + 10);
    else if (e.key === 'f') $('fsBtn').click();
    else if (e.key === 'm') $('muteBtn').click();
  });
  let idleTimer;
  $('player').addEventListener('mousemove', () => {
    $('player').classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => $('player').classList.add('idle'), 2500);
  });

  // ------------------------------------------------------------------ yan panel
  let currentTab = 'members';
  $('tabs').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    currentTab = b.dataset.tab;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== currentTab));
    if (currentTab === 'log') { unreadLog = 0; $('logCnt').classList.add('hidden'); }
    if (currentTab === 'chat') { unreadChat = 0; $('chatCnt').classList.add('hidden'); }
  };
  $('showDebug').onchange = (e) => document.querySelectorAll('#logList .item[data-level=debug]').forEach((el) => el.classList.toggle('hidden', !e.target.checked));
  $('clearLog').onclick = () => ($('logList').innerHTML = '');

  const COLORS = ['#ff5c39', '#5aa9ff', '#3ccf8e', '#ffb03a', '#c77dff', '#ff5470', '#4dd4d4'];
  const colorFor = (s) => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  function renderMembers() {
    const ready = room.settings.readySeconds || 8;
    $('membersPane').innerHTML = room.members
      .map((m) => {
        const st = m.status;
        const ahead = st?.bufferedAhead || 0;
        const state = !st ? 'bağlanıyor' : st.error ? `hata: ${st.error}` : st.stalledMs > 500 ? 'arabelleğe alıyor' : st.paused ? 'duraklatıldı' : 'oynatıyor';
        const meta = st
          ? [
              st.level ? `${st.level}${st.autoLevel ? ' (oto)' : ''}` : '',
              `tampon ${ahead.toFixed(1)} sn`,
              `sapma ${st.drift ?? 0} ms`,
              `ping ${st.rtt ?? '?'} ms`,
              st.bandwidth ? `${(st.bandwidth / 1e6).toFixed(1)} Mbit/s` : '',
              st.audio ? `🔈 ${st.audio}` : '',
              st.sub1 ? `💬 ${st.sub1}${st.sub2 ? ' + ' + st.sub2 : ''}` : '',
              st.followHost ? 'oda ayarı' : 'kişisel ayar',
              st.muted ? 'sessiz' : '',
            ].filter(Boolean)
          : [];
        return `<div class="member"><div class="avatar" style="background:${colorFor(m.name)}">${esc(m.name[0]?.toUpperCase() || '?')}</div>
          <div style="flex:1;min-width:0"><div class="name">${esc(m.name)} ${m.isHost ? '👑' : ''} ${m.id === me?.id ? '<span class="badge">sen</span>' : ''} <span class="muted" style="font-weight:400;font-size:12px">· ${esc(state)}</span></div>
          <div class="meta">${meta.map(esc).join('<span>·</span>')}</div>
          <div class="bar"><div style="width:${Math.min(100, (ahead / ready) * 100)}%;background:${ahead >= ready ? 'var(--ok)' : 'var(--warn)'}"></div></div></div></div>`;
      })
      .join('');
    if (room.state.phase === 'preparing') renderState();
  }

  function renderStats() {
    if (currentTab !== 'stats' || !stats) return;
    const c = stats.cache, pf = stats.prefetch, up = stats.upstream, src = room.source;
    const pct = (c.bytes / c.maxBytes) * 100;
    let html = `<div class="section-title">Sunucu tamponu</div>
      <div class="bigbar"><div style="left:0;width:${pct}%;background:var(--info)"></div></div>
      <dl class="kv"><dt>Kullanılan</dt><dd>${mb(c.bytes)} / ${mb(c.maxBytes)} (${pct.toFixed(1)}%)</dd>
      <dt>Parça</dt><dd>${c.entries} · indiriliyor ${c.inflight}</dd>
      <dt>İsabet / ıska</dt><dd>${c.hits} / ${c.misses}</dd><dt>Tahliye</dt><dd>${c.evictions}</dd>
      <dt>Odaya gönderilen</dt><dd>${mb(stats.served)}</dd></dl>`;
    if (pf) {
      html += `<div class="section-title">Ön-yükleme</div><dl class="kv">
        <dt>Durum</dt><dd>${pf.done ? 'sona kadar tamam' : pf.budgetFull ? 'tampon dolu, izledikçe ilerliyor' : pf.running ? 'indiriliyor' : 'beklemede'}</dd>
        <dt>Oda konumu</dt><dd>${fmt(pf.position)}</dd>
        <dt>İleride hazır</dt><dd>${fmt(pf.aheadSec)} (${mb(pf.aheadBytes)})</dd>
        <dt>Segment</dt><dd>${pf.cachedSegs} / ${pf.totalSegs} önbellekte</dd>
        <dt>Hız</dt><dd>${((pf.rateBps * 8) / 1e6).toFixed(1)} Mbit/s</dd>
        <dt>İndirilen / hata</dt><dd>${pf.fetched} / ${pf.failed}</dd></dl>`;
    }
    html += `<div class="section-title">Kaynak sunucu</div><dl class="kv"><dt>İstek</dt><dd>${up.requests}</dd><dt>İndirilen</dt><dd>${mb(up.bytes)}</dd><dt>Hata</dt><dd>${up.errors}</dd><dt>Son hata</dt><dd>${esc(up.lastError || '—')}</dd></dl>`;
    if (src) {
      html += `<div class="section-title">Video</div><dl class="kv"><dt>Tür</dt><dd>${src.kind.toUpperCase()}${src.live ? ' · canlı' : ''}</dd>
        <dt>Süre</dt><dd>${fmt(src.duration)}</dd>
        <dt>Çözünürlükler</dt><dd>${src.variants.map((v) => `${v.height || '?'}p${v.bandwidth ? ' ' + (v.bandwidth / 1e6).toFixed(1) + 'M' : ''}`).join(', ')}</dd>
        <dt>Ön-yüklenen</dt><dd>${esc(src.best)}</dd>
        <dt>Ses</dt><dd>${esc(src.audios.map((a) => a.label || a.name).join(', ') || '—')}</dd>
        <dt>Altyazı</dt><dd>${esc(src.subtitles.map((s) => `${s.name}${s.ready ? '' : ' (hazırlanıyor)'}`).join(', ') || '—')}</dd>
        <dt>Kaynak URL</dt><dd>${esc(src.url)}</dd></dl>`;
    }
    const lvl = hls?.levels?.[hls.currentLevel];
    let q = {};
    try { q = video.getVideoPlaybackQuality?.() || {}; } catch {}
    html += `<div class="section-title">Bu cihaz</div><dl class="kv">
      <dt>Çözünürlük</dt><dd>${lvl ? lvl.height + 'p' : video.videoHeight ? video.videoHeight + 'p' : '—'} ${hls?.autoLevelEnabled ? '(otomatik)' : ''}</dd>
      <dt>Görüntü</dt><dd>${video.videoWidth}×${video.videoHeight}</dd>
      <dt>Tampon</dt><dd>${bufferedAhead().toFixed(1)} sn (hedef ${prefs.clientBuf} sn)</dd>
      <dt>Bant tahmini</dt><dd>${hls ? (hls.bandwidthEstimate / 1e6).toFixed(1) + ' Mbit/s' : '—'}</dd>
      <dt>Sapma</dt><dd>${Math.round(lastDrift * 1000)} ms · hız ×${video.playbackRate.toFixed(2)}</dd>
      <dt>Saat farkı</dt><dd>${Math.round(clock.offset)} ms · ping ${clock.rtt} ms</dd>
      <dt>Düşen kare</dt><dd>${q.droppedVideoFrames ?? '—'} / ${q.totalVideoFrames ?? '—'}</dd></dl>`;
    $('statsPane').innerHTML = html;
  }
  setInterval(renderStats, 1000);

  function addChat(c, silent) {
    const el = document.createElement('div');
    el.className = 'msg';
    el.innerHTML = `<span class="muted" style="font-size:10px">${new Date(c.ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</span> <b>${esc(c.name)}</b>${esc(c.text)}`;
    $('chatList').appendChild(el);
    $('chatList').scrollTop = 1e9;
    if (!silent && currentTab !== 'chat') {
      unreadChat++;
      $('chatCnt').textContent = unreadChat;
      $('chatCnt').classList.remove('hidden');
      toast('info', `💬 ${c.name}`, c.text);
    }
  }
  $('chatForm').onsubmit = (e) => {
    e.preventDefault();
    const text = $('chatInput').value.trim();
    if (text) send({ type: 'chat', text });
    $('chatInput').value = '';
  };

  // Ayarlar
  function renderSettings() {
    const s = room.settings || {};
    $('setWait').checked = !!s.waitForAll;
    $('setReady').value = s.readySeconds ?? 8;
    $('setMaxWait').value = s.maxWaitSeconds ?? 25;
    $('setStall').checked = !!s.pauseOnStall;
    $('setName').value = myName;
    $('setToasts').value = prefs.toasts;
    $('setDesktop').checked = prefs.desktop;
    $('setClientBuf').value = prefs.clientBuf;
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
  $('setDesktop').onchange = async (e) => {
    prefs.desktop = e.target.checked;
    if (prefs.desktop && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    savePrefs();
  };
  $('setClientBuf').onchange = (e) => {
    prefs.clientBuf = Math.max(30, Number(e.target.value) || 120);
    savePrefs();
    if (hls) { hls.config.maxBufferLength = prefs.clientBuf; hls.config.maxMaxBufferLength = Math.max(prefs.clientBuf * 2, 300); }
    localNotify('info', 'İstemci tampon hedefi', `${prefs.clientBuf} sn`);
  };

  connect();
})();
