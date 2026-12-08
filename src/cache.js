// Bayt sınırlı segment önbelleği (varsayılan 400 MB).
// Tahliye sırası: oynatma noktasının gerisinde kalanlar önce, sonra en uzak ileridekiler,
// en son da en eski kullanılanlar. Öncelik bilgisini prefetcher bir callback ile verir.

export class ByteCache {
  constructor(maxBytes, { onEvict } = {}) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.map = new Map(); // key -> { buf, type, size, at, meta }
    this.inflight = new Map(); // key -> Promise
    this.scorer = null; // (meta) => sayı; büyük olan önce atılır
    this.onEvict = onEvict;
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  has(key) {
    return this.map.has(key);
  }

  get(key) {
    const e = this.map.get(key);
    if (e) {
      e.at = Date.now();
      this.hits++;
    }
    return e;
  }

  set(key, buf, type, meta = {}) {
    if (this.map.has(key)) return this.map.get(key);
    const size = buf.length;
    if (size > this.maxBytes) return null;
    this.#makeRoom(size, meta);
    const e = { buf, type, size, at: Date.now(), meta };
    this.map.set(key, e);
    this.bytes += size;
    return e;
  }

  // Yer açılabilir mi? (prefetcher, ileriyi doldururken gerisini atmak için kullanır)
  canFit(size, meta) {
    if (this.bytes + size <= this.maxBytes) return true;
    let freeable = 0;
    const s = this.scorer;
    const incoming = s ? s(meta) : -Infinity;
    for (const e of this.map.values()) {
      if (!s) {
        freeable += e.size;
      } else if (s(e.meta) > incoming) {
        freeable += e.size;
      }
      if (this.bytes - freeable + size <= this.maxBytes) return true;
    }
    return false;
  }

  #makeRoom(size, meta) {
    if (this.bytes + size <= this.maxBytes) return;
    const s = this.scorer;
    const entries = [...this.map.entries()];
    entries.sort((a, b) => {
      if (s) {
        const d = s(b[1].meta) - s(a[1].meta);
        if (d !== 0) return d;
      }
      return a[1].at - b[1].at;
    });
    for (const [k, e] of entries) {
      if (this.bytes + size <= this.maxBytes) break;
      this.map.delete(k);
      this.bytes -= e.size;
      this.evictions++;
      this.onEvict?.(k, e);
    }
  }

  // Aynı anahtar için eşzamanlı indirmeleri tekilleştirir.
  async getOrFetch(key, fetcher, meta) {
    const hit = this.get(key);
    if (hit) return { entry: hit, cached: true };
    if (this.inflight.has(key)) {
      const entry = await this.inflight.get(key);
      return { entry, cached: true };
    }
    this.misses++;
    const p = (async () => {
      const { buf, type } = await fetcher();
      return this.set(key, buf, type, meta) || { buf, type, size: buf.length, meta };
    })();
    this.inflight.set(key, p);
    try {
      const entry = await p;
      return { entry, cached: false };
    } finally {
      this.inflight.delete(key);
    }
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
  }

  stats() {
    return {
      bytes: this.bytes,
      maxBytes: this.maxBytes,
      entries: this.map.size,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      inflight: this.inflight.size,
    };
  }
}
