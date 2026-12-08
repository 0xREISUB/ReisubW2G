// Altyazı dönüştürme: segmentli WebVTT birleştirme, SRT/ASS -> VTT, dil tahmini.

const tsToSec = (ts) => {
  const p = ts.trim().replace(',', '.').split(':');
  let s = 0;
  for (const x of p) s = s * 60 + parseFloat(x);
  return s;
};

const secToTs = (s) => {
  if (s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toFixed(3).padStart(6, '0');
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec}`;
};

export function parseVtt(text) {
  const cues = [];
  let map = null;
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n');
    const head = lines[0] || '';
    if (head.startsWith('WEBVTT')) {
      const m = b.match(/X-TIMESTAMP-MAP=([^\n]+)/);
      if (m) {
        const mp = /MPEGTS:(\d+)/.exec(m[1]);
        const lc = /LOCAL:([\d:.]+)/.exec(m[1]);
        map = { mpegts: mp ? Number(mp[1]) : 0, local: lc ? tsToSec(lc[1]) : 0 };
      }
      continue;
    }
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const [a, rest] = lines[idx].split('-->');
    const end = rest.trim().split(/\s+/)[0];
    const txt = lines.slice(idx + 1).join('\n').trim();
    if (!txt) continue;
    cues.push({ start: tsToSec(a), end: tsToSec(end), text: txt });
  }
  return { cues, map };
}

export function parseSrt(text) {
  const cues = [];
  for (const b of text.replace(/\r/g, '').replace(/^﻿/, '').split(/\n{2,}/)) {
    const lines = b.split('\n');
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const [a, c] = lines[idx].split('-->');
    const txt = lines.slice(idx + 1).join('\n').trim();
    if (txt) cues.push({ start: tsToSec(a), end: tsToSec(c.trim().split(/\s+/)[0]), text: txt });
  }
  return cues;
}

export function parseAss(text) {
  const cues = [];
  let fmt = null;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (line.startsWith('Format:') && !fmt) {
      // [Events] bölümündeki format satırı Dialogue'dan hemen önce gelir; Styles format'ını atla
      continue;
    }
    if (line.startsWith('[Events]')) fmt = 'events';
    if (fmt && line.startsWith('Dialogue:')) {
      const parts = line.slice(9).split(',');
      if (parts.length < 10) continue;
      const start = tsToSec(parts[1]);
      const end = tsToSec(parts[2]);
      const txt = parts
        .slice(9)
        .join(',')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/gi, '\n')
        .trim();
      if (txt) cues.push({ start, end, text: txt });
    }
  }
  return cues;
}

export function toVtt(cues) {
  const out = ['WEBVTT', ''];
  cues.forEach((c) => {
    out.push(`${secToTs(c.start)} --> ${secToTs(c.end)}`);
    out.push(c.text, '');
  });
  return out.join('\n');
}

export function anyToCues(text, hint = '') {
  const t = text.replace(/^﻿/, '');
  if (t.trimStart().startsWith('WEBVTT')) return parseVtt(t).cues;
  if (/\[Script Info\]|Dialogue:/i.test(t) || /\.(ass|ssa)(\?|$)/i.test(hint)) return parseAss(t);
  return parseSrt(t);
}

// Segmentli HLS altyazı parçalarını tek bir cue listesine çevirir.
// X-TIMESTAMP-MAP sezgisi: ilk segmentin eşlemesini taban kabul et.
export function mergeSegmentedVtt(segTexts) {
  let base = null;
  const all = [];
  const seen = new Set();
  for (const txt of segTexts) {
    const { cues, map } = parseVtt(txt);
    let off = 0;
    if (map) {
      const v = map.mpegts / 90000 - map.local;
      if (base === null) base = v;
      off = v - base;
    }
    for (const c of cues) {
      const s = c.start + off;
      const e = c.end + off;
      const k = `${s.toFixed(2)}|${e.toFixed(2)}|${c.text}`;
      if (seen.has(k)) continue;
      seen.add(k);
      all.push({ start: s, end: e, text: c.text });
    }
  }
  all.sort((a, b) => a.start - b.start);
  return all;
}

const LANGS = [
  ['tr', /(^|[^a-z])(tr|tur|turkish|türkçe|turkce)([^a-z]|$)/i],
  ['en', /(^|[^a-z])(en|eng|english|ingilizce)([^a-z]|$)/i],
  ['de', /(^|[^a-z])(de|ger|deu|german|deutsch)([^a-z]|$)/i],
  ['fr', /(^|[^a-z])(fr|fre|fra|french)([^a-z]|$)/i],
  ['es', /(^|[^a-z])(es|spa|spanish)([^a-z]|$)/i],
  ['ar', /(^|[^a-z])(ar|ara|arabic)([^a-z]|$)/i],
  ['ru', /(^|[^a-z])(ru|rus|russian)([^a-z]|$)/i],
];

export function guessLang(...hints) {
  const s = hints.filter(Boolean).join(' ').toLowerCase();
  for (const [code, re] of LANGS) if (re.test(s)) return code;
  return '';
}

export const LANG_NAMES = {
  tr: 'Türkçe', en: 'İngilizce', de: 'Almanca', fr: 'Fransızca', es: 'İspanyolca',
  ar: 'Arapça', ru: 'Rusça', it: 'İtalyanca', ja: 'Japonca', ko: 'Korece',
  tur: 'Türkçe', eng: 'İngilizce',
};
