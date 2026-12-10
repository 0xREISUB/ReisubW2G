// Canlı yayın: kaynağın kayan penceresini (son birkaç dakika) oda açıldığından beri büyüyen
// tek bir listeye çevirir. Böylece 0. saniye herkes için aynı andır ve normal senkron çalışır.
// Bütün listeler (kaliteler, ses parçaları) aynı kaynak sıra numarasından başlar; hls.js
// kalite değiştirirken parçaları sıra numarasıyla eşleştirir.

const segId = (s) => (s.br ? `${s.url}|${s.br}` : s.url);

export class LiveList {
  constructor(url) {
    this.url = url;
    this.segments = []; // { url, br, duration, start, seq (kaynak), key, map, disc, pdt }
    this.seen = new Set();
    this.lastSeq = null;
    this.firstSeq = 0; // sunduğumuz listedeki MEDIA-SEQUENCE
    this.targetDuration = 0;
    this.version = 3;
    this.endList = false;
    this.totalDuration = 0;
    this.encrypted = false;
    this.mapUrl = null;
    this.loaded = false;
  }

  // İlk yükleme: base verilirse o sıra numarasından, verilmezse son `keep` segmentten başla.
  // base: { seq } ortak başlangıç. Dönen: eklenen segment sayısı.
  merge(parsed, base = null, keep = 4) {
    this.targetDuration = Math.max(this.targetDuration, parsed.targetDuration || 0);
    this.version = Math.max(this.version, parsed.version || 3);
    if (parsed.encrypted) this.encrypted = true;
    if (parsed.endList) this.endList = true;
    const segs = parsed.segments;
    let fresh;
    if (!this.loaded) {
      this.loaded = true;
      let from = Math.max(0, segs.length - keep);
      if (base && segs.length) {
        const i = segs.findIndex((s) => s.seq >= base.seq);
        // Sıra numaraları uyuşmuyorsa (farklı numaralanmış parça) sondan başla
        if (i >= 0 && segs[segs.length - 1].seq - base.seq < 1000) from = i;
        this.firstSeq = Math.max(0, (segs[from]?.seq ?? base.seq) - base.seq);
      }
      fresh = segs.slice(from);
    } else {
      fresh = segs.filter((s) => s.seq > this.lastSeq && !this.seen.has(segId(s)));
      // Sıra numarası açıkça geri gittiyse kaynak yeniden başlamıştır (adresler yalnızca yeni anahtarla
      // değiştiyse aynı parçalardır, eklenmez)
      if (!fresh.length && segs.length && segs[segs.length - 1].seq < this.lastSeq - 2 && !this.seen.has(segId(segs[segs.length - 1]))) {
        // Kaynak yeniden başlamış (sıra numarası sıfırlanmış): görmediklerimizi kesintiyle ekle
        fresh = segs.filter((s) => !this.seen.has(segId(s)));
        if (fresh.length) fresh[0] = { ...fresh[0], disc: true };
      }
    }
    for (const s of fresh) {
      const seg = { ...s, start: this.totalDuration };
      this.segments.push(seg);
      this.seen.add(segId(s));
      this.totalDuration += s.duration;
      if (s.map) this.mapUrl = /URI="([^"]*)"/.exec(s.map)?.[1] || this.mapUrl;
    }
    if (segs.length) this.lastSeq = Math.max(this.lastSeq ?? -1, segs[segs.length - 1].seq);
    return fresh.length;
  }

  // Biriktirilmiş liste (URL'ler mutlak; proxy'ye çevirme rewritePlaylist'te)
  text() {
    const td = Math.ceil(Math.max(this.targetDuration, ...this.segments.map((s) => s.duration), 1));
    const out = ['#EXTM3U', `#EXT-X-VERSION:${this.version}`, `#EXT-X-TARGETDURATION:${td}`,
      `#EXT-X-MEDIA-SEQUENCE:${this.firstSeq}`, '#EXT-X-PLAYLIST-TYPE:EVENT'];
    let key = null;
    let map = null;
    for (const s of this.segments) {
      if (s.disc) out.push('#EXT-X-DISCONTINUITY');
      if (s.key !== key) {
        out.push(s.key || '#EXT-X-KEY:METHOD=NONE');
        key = s.key;
      }
      if (s.map && s.map !== map) {
        out.push(s.map);
        map = s.map;
      }
      if (s.pdt) out.push(s.pdt);
      if (s.br) {
        const [a, b] = s.br.split('-').map(Number);
        out.push(`#EXT-X-BYTERANGE:${b - a + 1}@${a}`);
      }
      out.push(`#EXTINF:${s.duration.toFixed(3)},`, s.url);
    }
    if (this.endList) out.push('#EXT-X-ENDLIST');
    return out.join('\n') + '\n';
  }
}
