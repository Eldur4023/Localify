#!/usr/bin/env bash
# Portadas de YouTube con franjas lisas a los lados: se quedan en el cuadrado central; una
# miniatura de verdad no se toca.   tests/franjas.sh [ruta-al-binario-lux]   (necesita ffmpeg)
[ -z "$E2E_NETNS" ] && command -v unshare >/dev/null && exec env E2E_NETNS=1 unshare -rn bash -c 'ip link set lo up && exec bash "$0" "$@"' "$0" "$@"
REPO=$(cd "$(dirname "$0")/.." && pwd); LUX=$(realpath "${1:-$REPO/build/vendor/lux/lux}")
W=$(mktemp -d); trap 'kill $P 2>/dev/null; rm -rf "$W"' EXIT
cp -r $REPO/app $W/app; rm -rf $W/app/data; C=$W/h/Music/Localify/covers; T="$W/h/Music/Localify/A/B"; mkdir -p $C "$T"
gen() { ffmpeg -v error -y -f lavfi -i "$1" -vf "$2" -frames:v 1 -q:v 2 "$3"; }
gen "testsrc2=s=720x720" "pad=1280:720:280:0:0x501010" $C/track2-franjas.jpg
gen "testsrc2=s=270x270" "pad=480:270:105:0:0x104050,pad=480:360:0:45:black" $C/album-cuatro.jpg
gen "testsrc2=s=1280x720" null $C/track2-real.jpg
gen "testsrc2=s=544x544" null $C/track2-cuadrada.jpg
gen "testsrc2=s=720x720" "pad=1280:720:280:0:0x501010" "$T/thumb-16x9.jpg"
cp "$T/thumb-16x9.jpg" $C/track2-tarde.jpg; H=$(md5sum < $C/track2-real.jpg)
(cd $W/app && HOME=$W/h exec $LUX . --port 8798 --no-watch >$W/log 2>&1) & P=$!
vivo() { kill -0 $P 2>/dev/null || { echo '  FAIL  el servidor no arrancó'; grep -A3 error $W/log; exit 1; }; }
q() { python3 -c 'import sqlite3,sys;c=sqlite3.connect(sys.argv[1],timeout=5);r=c.execute(sys.argv[2]).fetchall();c.commit();print(r)' $W/app/data/localify.db "$1" 2>/dev/null; }
for i in $(seq 60); do q "insert into tracks(id,title,duration_ms) values('TT','B',1000)" >/dev/null && q "insert into audio_files(track_id,rel_path,format,size_bytes,source) values('TT','A/B/audio.opus','opus',1,'imported')" | grep -q '\[' && break; vivo; sleep 0.1; done
for i in $(seq 100); do q "select value from settings where key='franjas_recortadas'" | grep -q "'1'" && break; vivo; sleep 0.3; done
fail=0; ok() { if [ "$2" = "$3" ]; then echo "  ok    $1"; else echo "  FAIL  $1: got [$2] want [$3]"; fail=1; fi; }
dim() { ffprobe -v error -show_entries stream=width,height -of csv=p=0 "$1"; }
ok "franjas lisas 16:9 -> cuadrado" "$(dim $C/track2-franjas.jpg)" 720,720
ok "4:3 con barras negras -> cuadrado" "$(dim $C/album-cuatro.jpg)" 270,270
ok "miniatura de verdad intacta" "$(md5sum < $C/track2-real.jpg)" "$H"
ok "ya cuadrada intacta" "$(dim $C/track2-cuadrada.jpg)" 544,544
ok "miniatura de la carpeta -> cover.jpg" "$(dim "$T/cover.jpg")" 720,720
ok "sin thumb-16x9 falso" "$([ -e "$T/thumb-16x9.jpg" ] && echo hay)" ""
ok "se sirve cuadrada" "$(curl -s localhost:8798/api/cover/track/TT -o $W/o.jpg; dim $W/o.jpg)" 720,720
[ $fail = 0 ] || grep -iE "error|warn" $W/log | tail -20
exit $fail
