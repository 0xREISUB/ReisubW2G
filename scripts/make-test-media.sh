#!/usr/bin/env bash
# Test için çok çözünürlüklü, çok sesli, segmentli altyazılı bir HLS yayını üretir.
# Çıktı: testmedia/hls/master.m3u8 ve testmedia/movie.mp4
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=testmedia
DUR=${DUR:-300}
rm -rf "$OUT"; mkdir -p "$OUT/hls"
cd "$OUT/hls"

enc() { # isim yükseklik bitrate
  mkdir -p "v$1"
  ffmpeg -loglevel error -y -f lavfi -i "testsrc=size=$(( $1 * 16 / 9 ))x$1:rate=25:duration=$DUR" \
    -c:v libx264 -preset ultrafast -b:v "$2" -g 50 -keyint_min 50 -sc_threshold 0 -pix_fmt yuv420p \
    -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename "v$1/s%04d.ts" "v$1/index.m3u8"
}
echo "Video varyantları kodlanıyor ($DUR sn)…"
enc 1080 4500k & enc 720 2500k & enc 360 700k & wait

aud() { # isim frekans
  mkdir -p "a_$1"
  ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=$2:duration=$DUR" -c:a aac -b:a 128k \
    -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename "a_$1/s%04d.aac" "a_$1/index.m3u8"
}
echo "Ses parçaları…"
aud en 440 & aud tr 660 & wait

echo "Segmentli altyazılar…"
node - "$DUR" <<'EOF'
const fs = require('fs');
const DUR = Number(process.argv[2]);
const ts = (s) => { const h = Math.floor(s/3600), m = Math.floor(s%3600/60), x = (s%60).toFixed(3).padStart(6,'0'); return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${x}`; };
for (const [lang, word] of [['en', 'English line'], ['tr', 'Türkçe satır']]) {
  fs.mkdirSync(`s_${lang}`, { recursive: true });
  const segs = [];
  for (let i = 0; i * 10 < DUR; i++) {
    const start = i * 10, end = Math.min(DUR, start + 10);
    let body = 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n';
    for (let t = start; t < end; t += 2) body += `${ts(t + 0.2)} --> ${ts(t + 1.8)}\n${word} ${t / 2 + 1} (t=${t}s)\n\n`;
    fs.writeFileSync(`s_${lang}/s${String(i).padStart(4,'0')}.vtt`, body);
    segs.push(`#EXTINF:${end - start},\ns${String(i).padStart(4,'0')}.vtt`);
  }
  fs.writeFileSync(`s_${lang}/index.m3u8`, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-PLAYLIST-TYPE:VOD\n${segs.join('\n')}\n#EXT-X-ENDLIST\n`);
}
EOF

cat > master.m3u8 <<'EOF'
#EXTM3U
#EXT-X-VERSION:4
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="a_en/index.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Türkçe Dublaj",LANGUAGE="tr",DEFAULT=NO,AUTOSELECT=YES,URI="a_tr/index.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="s_en/index.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="Türkçe",LANGUAGE="tr",DEFAULT=NO,AUTOSELECT=YES,URI="s_tr/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2",AUDIO="aud",SUBTITLES="sub"
v360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2700000,RESOLUTION=1280x720,CODECS="avc1.42c01f,mp4a.40.2",AUDIO="aud",SUBTITLES="sub"
v720/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4700000,RESOLUTION=1920x1080,CODECS="avc1.42c028,mp4a.40.2",AUDIO="aud",SUBTITLES="sub"
v1080/index.m3u8
EOF
cd ..
echo "Tek çözünürlüklü HLS (ses gömülü, master yok)…"
mkdir -p single
ffmpeg -loglevel error -y -f lavfi -i "testsrc2=size=1920x1080:rate=25:duration=$DUR" -f lavfi -i "sine=frequency=550:duration=$DUR" \
  -c:v libx264 -preset ultrafast -b:v 4500k -g 50 -keyint_min 50 -sc_threshold 0 -pix_fmt yuv420p -c:a aac -b:a 128k \
  -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename "single/s%04d.ts" single/index.m3u8
echo "MP4 dosyası…"
ffmpeg -loglevel error -y -f lavfi -i "testsrc=size=1280x720:rate=25:duration=$DUR" -f lavfi -i "sine=frequency=500:duration=$DUR" \
  -c:v libx264 -preset ultrafast -b:v 3000k -pix_fmt yuv420p -c:a aac -movflags +faststart movie.mp4
du -sh hls movie.mp4
echo "Tamam."
