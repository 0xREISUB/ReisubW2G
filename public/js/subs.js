// İstemci tarafı altyazı: VTT ayrıştırma ve çift satır çizim.
(function () {
  const tsToSec = (ts) => {
    const p = ts.trim().replace(',', '.').split(':');
    let s = 0;
    for (const x of p) s = s * 60 + parseFloat(x);
    return s;
  };
  function parseVtt(text) {
    const cues = [];
    for (const b of text.replace(/\r/g, '').split(/\n{2,}/)) {
      const lines = b.split('\n');
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const [a, rest] = lines[i].split('-->');
      const txt = lines.slice(i + 1).join('\n').trim();
      if (txt) cues.push({ start: tsToSec(a), end: tsToSec(rest.trim().split(/\s+/)[0]), text: txt });
    }
    cues.sort((x, y) => x.start - y.start);
    return cues;
  }
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function cueHtml(t) {
    // <i>, <b>, <u> dışındaki etiketleri temizle
    let h = esc(t.replace(/<(?!\/?[ibu]>)[^>]+>/g, ''));
    h = h.replace(/&lt;(\/?)([ibu])&gt;/g, '<$1$2>');
    return h;
  }
  // İkili arama ile aktif cue'lar
  function active(cues, t) {
    let lo = 0, hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) lo = mid + 1;
      else hi = mid;
    }
    const out = [];
    for (let i = lo - 1; i >= 0 && i >= lo - 20; i--) if (cues[i].end > t) out.unshift(cues[i]);
    return out;
  }
  window.W2GSubs = { parseVtt, cueHtml, active };
})();
