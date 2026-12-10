#!/usr/bin/env bash
# Canlı yayın testi için sahte HLS yayını: 720p + 360p, 2 sn segment, son 6 segment tutulur
# (eskiler silinir, gerçek bir canlı yayın gibi). Ekranda saat yazar; izleyicilerin aynı anı
# görüp görmediği gözle kontrol edilebilir. Test sitesi /live/master.m3u8 olarak sunar.
# Kullanım: npm run fakelive   (Ctrl+C ile durur)
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=testmedia/live
rm -rf "$OUT" && mkdir -p "$OUT"
exec ffmpeg -hide_banner -loglevel warning -re \
  -f lavfi -i "testsrc2=size=1280x720:rate=25" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000" \
  -filter_complex "[0:v]drawtext=text='CANLI %{localtime\:%H\\\\\:%M\\\\\:%S}':fontsize=64:fontcolor=white:box=1:boxcolor=black@0.6:x=40:y=40,split=2[a][b];[b]scale=640:360[b2]" \
  -map "[a]" -map "[b2]" -map 1:a -map 1:a \
  -c:v libx264 -preset veryfast -g 50 -keyint_min 50 -sc_threshold 0 \
  -b:v:0 2500k -b:v:1 600k -c:a aac -b:a 96k \
  -f hls -hls_time 2 -hls_list_size 6 -hls_flags delete_segments+independent_segments \
  -var_stream_map "v:0,a:0 v:1,a:1" -master_pl_name master.m3u8 \
  -hls_segment_filename "$OUT/v%v_%05d.ts" "$OUT/v%v.m3u8"
