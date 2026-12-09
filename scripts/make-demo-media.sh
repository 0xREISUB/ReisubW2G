#!/usr/bin/env bash
# README ekran görüntüleri için demo yayını: denize batan güneş (ffmpeg ile çizilir),
# tek 1080p varyant (alt kaliteleri sunucu üretir), İngilizce ve Türkçe altyazı.
# Çıktı: testmedia/demo/master.m3u8 — test sitesinde /watch/demo
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=testmedia/demo
DUR=${DUR:-150}
rm -rf "$OUT"; mkdir -p "$OUT/v" "$OUT/s_en" "$OUT/s_tr"

# Sahne 640x360'ta geq ile çizilir, 1080p'ye büyütülür (yumuşak geçişler büyütmeye dayanır)
HZ=226
SX="(320+T*0.15)"; SY="(150+T*0.42)"   # güneş yavaşça ufka iner
D="hypot(X-$SX,(Y-$SY)*1.05)"
TT="(Y/$HZ)"
SR="(14+226*pow($TT,2.4)+40*sin($TT*PI))"
SG="(16+120*pow($TT,3.2)+10*sin($TT*PI))"
SB="(46+60*sin($TT*PI*0.9)-10*$TT)"
GL="exp(-$D/70)"
K="clip((31-$D)/2.5,0,1)"
DY="(Y-$HZ)"
SH="exp(-abs(X-$SX)/(8+$DY*0.55))*(0.55+0.45*sin($DY*1.3-T*2.2+sin(X*0.07+T*0.6)*2.5))*exp(-$DY/180)"
sky() { echo "min(255,$2+$3*$GL)*(1-$K)+$1*$K"; }
sea() { echo "min(255,$1*exp(-$DY/70)+$2+$3*$SH+$4*sin($DY*0.9-T*1.4+sin(X*0.03+T*0.3)*3)*exp(-$DY/60))"; }
R="if(lt(Y,$HZ),$(sky 255 "$SR" 200),$(sea 110 16 235 6))"
G="if(lt(Y,$HZ),$(sky 222 "$SG" 120),$(sea 50 14 150 3))"
B="if(lt(Y,$HZ),$(sky 180 "$SB" 70),$(sea 70 36 90 5))"

echo "Demo videosu kodlanıyor ($DUR sn)…"
ffmpeg -loglevel error -y \
  -f lavfi -i "color=black:s=640x360:r=25:d=$DUR,format=rgb24,geq=r='$R':g='$G':b='$B',scale=1920:1080:flags=lanczos,gradfun=1.2:16,noise=c0s=5:c0f=t,format=yuv420p" \
  -f lavfi -i "anoisesrc=color=brown:amplitude=0.12:d=$DUR,lowpass=f=500,volume='0.55+0.45*sin(t*0.7)':eval=frame" \
  -map 0:v -map 1:a -c:v libx264 -preset medium -crf 20 -g 100 -keyint_min 100 -sc_threshold 0 \
  -c:a aac -b:a 96k -shortest \
  -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename "$OUT/v/s%04d.ts" "$OUT/v/index.m3u8"

echo "Altyazılar…"
node - "$DUR" "$OUT" <<'EOF'
const fs = require('fs');
const [DUR, OUT] = [Number(process.argv[2]), process.argv[3]];
const lines = {
  en: ['The tide always comes back, you know.', 'Then wait for it with me.', 'How long have we been sitting here?', 'Long enough to stop counting.', 'Look, it is touching the water now.', 'Everyone back home is watching this too.', 'Same sun, same second.', 'Then nobody misses the ending.', 'Pause it if you need a minute.', 'No. Let it go down.'],
  tr: ['Gelgit hep geri gelir, biliyorsun.', 'O zaman benimle bekle.', 'Ne zamandır burada oturuyoruz?', 'Saymayı bırakacak kadar uzun.', 'Bak, suya değiyor şimdi.', 'Evdeki herkes de bunu izliyor.', 'Aynı güneş, aynı saniye.', 'O zaman kimse sonu kaçırmaz.', 'Bir dakikaya ihtiyacın olursa durdur.', 'Hayır. Bıraksın batsın.'],
};
const ts = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = (s % 60).toFixed(3).padStart(6, '0'); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${x}`; };
for (const [lang, list] of Object.entries(lines)) {
  let body = 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000\n\n';
  for (let t = 0, i = 0; t + 3 < DUR; t += 5, i++) body += `${ts(t + 0.4)} --> ${ts(t + 4.4)}\n${list[i % list.length]}\n\n`;
  fs.writeFileSync(`${OUT}/s_${lang}/all.vtt`, body);
  fs.writeFileSync(`${OUT}/s_${lang}/index.m3u8`, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${DUR}\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:${DUR},\nall.vtt\n#EXT-X-ENDLIST\n`);
}
EOF

cat > "$OUT/master.m3u8" <<'EOF'
#EXTM3U
#EXT-X-VERSION:4
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="s_en/index.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="Türkçe",LANGUAGE="tr",DEFAULT=NO,AUTOSELECT=YES,URI="s_tr/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",SUBTITLES="sub"
v/index.m3u8
EOF
echo "Hazır: $OUT/master.m3u8"
