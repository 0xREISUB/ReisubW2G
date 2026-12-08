// Sayfanın kendi dünyasında çalışır: bellekte (blob) oluşturulan ya da uzantısız adresten gelen m3u8'leri fark eder.
(() => {
  if (window.__w2gHook) return;
  window.__w2gHook = true;
  const post = (d) => document.dispatchEvent(new CustomEvent('w2g-found', { detail: JSON.stringify(d) }));
  const isM3u = (t) => typeof t === 'string' && t.trimStart().startsWith('#EXTM3U');
  const origCreate = URL.createObjectURL;
  URL.createObjectURL = function (obj) {
    const url = origCreate.apply(this, arguments);
    try {
      if (obj instanceof Blob && obj.size < 4e6 && !/^(video|audio|image)\//.test(obj.type)) {
        obj.slice(0, 7).text().then((h) => {
          if (h === '#EXTM3U') obj.text().then((text) => post({ kind: 'hls', inline: true, text, href: location.href }));
        }).catch(() => {});
      }
    } catch {}
    return url;
  };
  const noExt = (u) => { try { return !/\.m3u8$/i.test(new URL(u, location.href).pathname); } catch { return false; } };
  const origFetch = window.fetch;
  window.fetch = function (input) {
    const p = origFetch.apply(this, arguments);
    try {
      const u = typeof input === 'string' ? input : input?.url;
      if (u && noExt(u) && !/^(blob|data):/.test(u)) {
        p.then((r) => {
          const len = Number(r.headers.get('content-length') || 0);
          if (len > 2e6) return;
          r.clone().text().then((t) => { if (isM3u(t)) post({ kind: 'hls', url: new URL(u, location.href).href }); }).catch(() => {});
        }).catch(() => {});
      }
    } catch {}
    return p;
  };
  const XO = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    try {
      if (u && noExt(String(u)) && !/^(blob|data):/.test(String(u))) {
        const abs = new URL(String(u), location.href).href;
        this.addEventListener('load', () => {
          try {
            if ((this.responseType === '' || this.responseType === 'text') && isM3u(this.responseText)) post({ kind: 'hls', url: abs });
          } catch {}
        });
      }
    } catch {}
    return XO.apply(this, arguments);
  };
})();
