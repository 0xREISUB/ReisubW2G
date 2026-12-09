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
  // VTT/SRT'deki &amp; &lt; &#39; gibi kaçışlar ekranda harfiyen görünmesin
  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '‎', rlm: '‏' };
  const unent = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
  function cueHtml(t) {
    // <i>, <b>, <u> dışındaki etiketleri temizle, kaçışları çöz, sonra güvenli HTML'e çevir
    let h = esc(unent(t.replace(/<(?!\/?[ibu]>)[^>]+>/g, '')));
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
