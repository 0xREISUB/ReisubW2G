// Kaynak sunucuya (upstream) yakalanan başlıklarla istek atar.

const DROP = new Set([
  'host', 'connection', 'content-length', 'accept-encoding', 'range', 'if-range',
  'if-none-match', 'if-modified-since', 'upgrade-insecure-requests', 'transfer-encoding',
  'keep-alive', 'te', 'trailer', 'proxy-authorization', 'priority',
]);

export function sanitizeHeaders(h = {}) {
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    const key = k.toLowerCase();
    if (key.startsWith(':') || DROP.has(key) || key.startsWith('sec-fetch-dest')) continue;
    out[key] = v;
  }
  if (!out['user-agent']) {
    out['user-agent'] =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  }
  return out;
}

export const stats = { requests: 0, bytes: 0, errors: 0, lastError: null };

export async function upstreamFetch(url, headers, { range, timeoutMs = 30000, retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const h = { ...sanitizeHeaders(headers) };
      if (range) h.range = `bytes=${range}`;
      stats.requests++;
      const t0 = Date.now();
      const res = await fetch(url, { headers: h, signal: ctrl.signal, redirect: 'follow' });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        // Reddin kimden geldiğini anlamak için (CDN güvenlik kuralı mı, site mi): başlıklar ve gövdenin başı
        if (res.status === 401 || res.status === 403) {
          const body = await res.text().catch(() => '');
          const pick = ['server', 'x-cache', 'x-amz-cf-pop', 'x-amzn-waf-action', 'cf-ray', 'cf-mitigated', 'content-type', 'retry-after'];
          err.info = {
            headers: Object.fromEntries(pick.map((k) => [k, res.headers.get(k)]).filter(([, v]) => v)),
            body: body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240),
          };
        } else {
          try { await res.body?.cancel(); } catch {}
        }
        throw err;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      stats.bytes += buf.length;
      return {
        buf,
        type: res.headers.get('content-type') || 'application/octet-stream',
        status: res.status,
        headers: res.headers,
        ms: Date.now() - t0,
        finalUrl: res.url,
      };
    } catch (e) {
      lastErr = e;
      stats.errors++;
      stats.lastError = `${e.message} @ ${url.slice(0, 120)}`;
      if (e.status && e.status >= 400 && e.status < 500 && e.status !== 429) break;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export async function upstreamText(url, headers) {
  const r = await upstreamFetch(url, headers);
  return { text: r.buf.toString('utf8'), finalUrl: r.finalUrl || url, type: r.type };
}

// Toplam boyutu öğrenmek için 0-0 aralığı ister
export async function probeSize(url, headers) {
  const h = { ...sanitizeHeaders(headers), range: 'bytes=0-0' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { headers: h, signal: ctrl.signal });
    const cr = res.headers.get('content-range');
    const type = res.headers.get('content-type') || '';
    try { await res.body?.cancel(); } catch {}
    if (res.status === 206 && cr) {
      const total = Number(cr.split('/')[1]);
      return { size: Number.isFinite(total) ? total : 0, rangeOk: true, type };
    }
    return { size: Number(res.headers.get('content-length')) || 0, rangeOk: false, type };
  } finally {
    clearTimeout(timer);
  }
}
