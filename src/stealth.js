// Yakalama tarayıcısının her çerçevesine (iframe'ler dahil), sayfa betiklerinden ÖNCE enjekte edilir.
// Amaç: sayfanın bizi "normal bir Chrome" sanması ve gizli playlist'lerin raporlanması.
// Bu fonksiyon tarayıcıda çalışır; dış değişken kullanmamalı.
export function stealthInit() {
  const REPORT = 'https://w2g-report.invalid/r';
  const nativeSet = new WeakSet();
  const origToString = Function.prototype.toString;
  const fakeToString = function toString() {
    if (nativeSet.has(this)) return `function ${this.name || ''}() { [native code] }`;
    return origToString.call(this);
  };
  nativeSet.add(fakeToString);
  try {
    Object.defineProperty(Function.prototype, 'toString', { value: fakeToString, writable: true, configurable: true });
  } catch {}
  const mark = (fn, name) => {
    nativeSet.add(fn);
    try { Object.defineProperty(fn, 'name', { value: name, configurable: true }); } catch {}
    return fn;
  };
  const patch = (obj, key, fn) => {
    try { Object.defineProperty(obj, key, { value: mark(fn, key), writable: true, configurable: true }); } catch {}
  };
  const getter = (obj, key, fn) => {
    try { Object.defineProperty(obj, key, { get: mark(fn, `get ${key}`), configurable: true, enumerable: true }); } catch {}
  };

  // 1) console: CDP Runtime.enable serileştirme sızıntılarını (devtools tespiti) engelle
  for (const k of ['log', 'debug', 'info', 'warn', 'error', 'dir', 'dirxml', 'table', 'trace', 'group', 'groupCollapsed', 'groupEnd', 'clear', 'count', 'countReset', 'assert', 'profile', 'profileEnd', 'time', 'timeLog', 'timeEnd', 'timeStamp']) {
    if (typeof console[k] === 'function') patch(console, k, function () {});
  }

  // 2) otomasyon izleri
  getter(Navigator.prototype, 'webdriver', function () { return false; });
  getter(Navigator.prototype, 'languages', function () { return ['tr-TR', 'tr', 'en-US', 'en']; });
  if (navigator.userAgentData) {
    const fix = (list) => (list || []).map((b) => ({ brand: String(b.brand).replace(/HeadlessChrome/i, 'Google Chrome'), version: b.version }));
    const brands = fix(navigator.userAgentData.brands);
    getter(NavigatorUAData.prototype, 'brands', function () { return brands; });
    const orig = NavigatorUAData.prototype.getHighEntropyValues;
    patch(NavigatorUAData.prototype, 'getHighEntropyValues', function (hints) {
      return orig.call(this, hints).then((r) => {
        if (r.brands) r.brands = fix(r.brands);
        if (r.fullVersionList) r.fullVersionList = fix(r.fullVersionList);
        return r;
      });
    });
  }
  // iframe'lerde ve sanal ekranda dış pencere boyutu 0 görünebiliyor: her zaman makul değer döndür
  for (const [k, inner, extra] of [['outerWidth', 'innerWidth', 0], ['outerHeight', 'innerHeight', 85]]) {
    const d = Object.getOwnPropertyDescriptor(window, k) || Object.getOwnPropertyDescriptor(Window.prototype, k);
    const g = d && d.get;
    getter(window, k, function () {
      let v = 0;
      try { v = g ? g.call(window) : 0; } catch {}
      const min = (window.top === window ? window[inner] : 1280) + extra;
      return v >= min ? v : min;
    });
  }
  if (!navigator.plugins || navigator.plugins.length === 0) {
    const names = ['PDF Viewer', 'Chrome PDF Viewer', 'Chromium PDF Viewer', 'Microsoft Edge PDF Viewer', 'WebKit built-in PDF'];
    const list = names.map((name) => ({ name, filename: 'internal-pdf-viewer', description: 'Portable Document Format', length: 1 }));
    const arr = Object.assign(Object.create(null), list, {
      length: list.length,
      item: (i) => list[i] || null,
      namedItem: (n) => list.find((p) => p.name === n) || null,
      refresh: () => {},
    });
    getter(Navigator.prototype, 'plugins', function () { return arr; });
  }
  if (!window.chrome) {
    Object.defineProperty(window, 'chrome', {
      value: { app: { isInstalled: false }, runtime: {}, csi: mark(function () { return {}; }, 'csi'), loadTimes: mark(function () { return {}; }, 'loadTimes') },
      configurable: true,
      writable: true,
    });
  }
  // Yazılımsal GPU (SwiftShader/llvmpipe) adını gerçek bir GPU gibi göster
  for (const Ctx of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!Ctx) continue;
    const orig = Ctx.prototype.getParameter;
    patch(Ctx.prototype, 'getParameter', function (p) {
      const v = orig.call(this, p);
      if (p === 37445 && /Google|Mesa|SwiftShader/i.test(v)) return 'Google Inc. (Intel)';
      if (p === 37446 && /SwiftShader|llvmpipe|software/i.test(v)) return 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)';
      return v;
    });
  }
  if (navigator.permissions?.query) {
    const orig = navigator.permissions.query.bind(navigator.permissions);
    patch(Permissions.prototype, 'query', function (d) {
      if (d && d.name === 'notifications') return Promise.resolve({ state: Notification.permission === 'default' ? 'prompt' : Notification.permission, onchange: null });
      return orig(d);
    });
  }
  // Tespit sonrası pencereyi kapatma girişimlerini yut
  if (window === window.top) patch(window, 'close', function () {});

  // 3) Gizli playlist'leri raporla (blob: ve data: URL'leri ağda görünmez)
  const report = (data) => {
    try {
      const body = JSON.stringify({ ...data, href: location.href });
      if (!navigator.sendBeacon(REPORT, body)) throw 0;
    } catch {
      try { fetch(REPORT, { method: 'POST', body: JSON.stringify({ ...data, href: location.href }), mode: 'no-cors', keepalive: true }).catch(() => {}); } catch {}
    }
  };
  const origCreate = URL.createObjectURL;
  patch(URL, 'createObjectURL', function (obj) {
    const url = origCreate.call(URL, obj);
    try {
      if (obj instanceof Blob && obj.size > 10 && obj.size < 8e6) {
        obj.slice(0, 7).text().then((head) => {
          if (head === '#EXTM3U') obj.text().then((text) => report({ type: 'm3u8', via: 'blob', url, text }));
          else if (/^\s*<\?xml|<MPD/i.test(head)) obj.text().then((text) => /<MPD/i.test(text) && report({ type: 'mpd', via: 'blob', url, text: text.slice(0, 200) }));
        }).catch(() => {});
      }
    } catch {}
    return url;
  });
  const checkData = (u) => {
    try {
      if (typeof u === 'string' && /^data:[^,]*mpegurl/i.test(u)) {
        const [meta, payload] = u.split(',', 2);
        const text = /;base64/i.test(meta) ? atob(payload) : decodeURIComponent(payload);
        report({ type: 'm3u8', via: 'data', url: u.slice(0, 64), text });
      }
    } catch {}
  };
  const xo = XMLHttpRequest.prototype.open;
  patch(XMLHttpRequest.prototype, 'open', function (m, u) {
    checkData(String(u));
    return xo.apply(this, arguments);
  });
  const of = window.fetch;
  patch(window, 'fetch', function (input) {
    checkData(typeof input === 'string' ? input : input?.url);
    return of.apply(this, arguments);
  });

  // Playwright'ın küresel izlerini gizle
  try {
    for (const k of Object.getOwnPropertyNames(window)) {
      if (/^__pw|^__playwright/.test(k)) Object.defineProperty(window, k, { enumerable: false });
    }
  } catch {}
}

export const REPORT_HOST = 'w2g-report.invalid';
