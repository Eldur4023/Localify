#!/usr/bin/env bash
# Extremo a extremo del cliente + servidor (sin ventana): arranca un servidor y la app
# con un HOME y datos temporales y ejercita búsqueda, descarga desde el servidor,
# carpetas por canción, duplicados, la nube entre dos equipos y el uso sin vincular.
#   tests/serverify-e2e.sh [ruta-al-binario-lux]     (por defecto build/vendor/lux/lux)
# sin red (solo localhost): que YouTube no se cuele en las búsquedas ni en las descargas
[ -z "$E2E_NETNS" ] && command -v unshare >/dev/null && exec env E2E_NETNS=1 unshare -rn bash -c 'ip link set lo up && exec bash "$0" "$@"' "$0" "$@"
REPO=$(cd "$(dirname "$0")/.." && pwd); LUX=$(realpath "${1:-$REPO/build/vendor/lux/lux}")
W=$(mktemp -d); echo "W=$W"; trap 'kill $P1 $P2 $P3 2>/dev/null; [ -n "$KEEP" ] || rm -rf "$W"' EXIT
mkdir -p $W/srv $W/home; cp $REPO/server/server.lux $W/srv/
# el servidor solo atiende a su versión (la de app/version.txt): los curl de aquí la mandan via .curlrc
printf 'header = "X-Localify-Version: %s"\n' "$(tr -d '[:space:]' < $REPO/app/version.txt)" > $W/.curlrc; export CURL_HOME=$W
(cd $W/srv && SERVERIFY_CODE=abc123 JWT_SECRET=e2e-secret-0123456789 exec $LUX server.lux --port 8794 >$W/srv.log 2>&1) & P1=$!
cp -r $REPO/app $W/app; rm -rf $W/app/data
(cd $W/app && HOME=$W/home exec $LUX . --port 8795 --no-watch >$W/cl.log 2>&1) & P2=$!
for i in $(seq 60); do curl -sf localhost:8794/api/info >/dev/null && curl -sf -X POST -H 'content-type: application/json' -d '{"cmd":"server_status","args":"{}"}' localhost:8795/api/invoke -o /dev/null && break; sleep 0.3; done
inv() { curl -s -X POST -H 'content-type: application/json' -d "$(python3 -c 'import json,sys;print(json.dumps({"cmd":sys.argv[1],"args":sys.argv[2]}))' "$1" "${2:-{\}}")" localhost:8795/api/invoke; }
fail=0; ok() { if [[ "$2" == *"$3"* ]]; then echo "  ok    $1"; else echo "  FAIL  $1: got [${2:0:300}] want [$3]"; fail=1; fi; }
B=localhost:8794/api
# el servidor ya tiene una pista (sembrada con un equipo "de fuera" vinculado a mano)
TB=$(curl -s -X POST -H 'content-type: application/json' -d '{"code":"abc123","deviceId":"seed0000","name":"Seed","platform":"test"}' $B/pair | sed 's/.*"token":"\([^"]*\)".*/\1/')
# audio de verdad (ffmpeg lo valida al terminar la descarga) con la duración que se declara
tono() { ffmpeg -loglevel error -f lavfi -i "sine=f=440:d=$2" -c:a libopus -b:a 6k -y "$1"; }
tono $W/a.opus 266
curl -s -X PUT -H "Authorization: Bearer $TB" -F audio=@$W/a.opus -F ext=opus -F title=Yellow -F artist=Coldplay -F album=Parachutes -F duration_ms=266000 -F search_norm="yellow coldplay parachutes" $B/tracks/dQw4w9WgXcQ >/dev/null
ok "servidor: carpeta Artista/Título" "$(ls $W/srv/data/library/Coldplay/Yellow 2>&1)" audio.opus
ok "sin servidor: búsqueda local vacía" "$(inv search_query '{"q":"yellow"}')" '"tracks":[]'
ok "sin vincular: aportar biblioteca pide vincular" "$(inv server_sync_library)" SERVER_AUTH
ok "código malo" "$(inv server_connect '{"host":"127.0.0.1","port":8794,"code":"zzz"}')" server_bad_code
ok "sin vincular: no trae del servidor" "$(sqlite3 $W/app/data/localify.db "select count(*) from tracks where id='dQw4w9WgXcQ'")" 0
ok "vincular" "$(inv server_connect '{"host":"127.0.0.1","port":8794,"code":"abc123"}')" '"paired":true'
sleep 3
ok "equipo anunciado" "$(inv server_devices)" '"platform":"desktop"'
ok "estado" "$(inv server_status)" '"reachable":true'
ok "búsqueda trae del servidor" "$(inv search_query '{"q":"yellow"}')" 'dQw4w9WgXcQ'
ok "candidatos del servidor" "$(inv library_search_candidates '{"query":"coldplay yellow","limit":3}')" '"title":"Yellow"'
# descarga: debe venir del servidor (no hay yt-dlp que valga: la red está fuera) y quedar en su carpeta
inv player_play_track '{"trackId":"dQw4w9WgXcQ"}' >/dev/null
for i in $(seq 25); do [ -n "$(find $W/home -path '*Coldplay/Yellow/audio.*' 2>/dev/null)" ] && break; sleep 0.5; done
F=$(find $W/home -path '*Coldplay/Yellow/audio.*' 2>/dev/null | head -1); ok "audio descargado del servidor en Artista/Título" "$F" "Coldplay/Yellow/audio."
ok "audio válido (puede venir remuxado)" "$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$F" 2>&1)" 266.
sleep 1; ok "con su meta.json" "$(cat "$(dirname "$F")/meta.json" 2>&1)" '"id":"dQw4w9WgXcQ"'
# ── editor de audio: el WAV para editar, guardar como nueva y sobrescribir (sube la versión nueva) ──
curl -s localhost:8795/api/editor/wav/dQw4w9WgXcQ -o $W/e.wav
ok "editor: WAV de la canción" "$(ffprobe -v error -show_entries format=duration -of csv=p=0 $W/e.wav 2>&1)" 266.
ffmpeg -loglevel error -i $W/e.wav -t 100 -y $W/e2.wav
R=$(curl -s -F audio=@$W/e2.wav -F mode=new -F title="Yellow corta" localhost:8795/api/editor/save/dQw4w9WgXcQ)
ok "editor: guardar como nueva" "$R" '"trackId":"local_'
ok "editor: en su carpeta" "$(ls "$W/home/Music/Localify/Coldplay/Yellow corta" 2>&1)" audio.opus
ok "editor: la original intacta" "$(sqlite3 $W/app/data/localify.db "select duration_ms > 260000 from audio_files where track_id='dQw4w9WgXcQ'")" 1
R=$(curl -s -F audio=@$W/e2.wav -F mode=overwrite localhost:8795/api/editor/save/dQw4w9WgXcQ)
ok "editor: sobrescribir" "$R" '"trackId":"dQw4w9WgXcQ"'
ok "editor: duración nueva" "$(sqlite3 $W/app/data/localify.db "select duration_ms between 99000 and 101000 from tracks where id='dQw4w9WgXcQ'")" 1
ok "editor: el servidor tiene la versión nueva" "$(sqlite3 $W/srv/data/server.db "select rev || ':' || (duration_ms between 99000 and 101000) from tracks where id='dQw4w9WgXcQ'")" "2:1"
ok "perfil" "$(inv server_update_me '{"displayName":"Ana","bio":"hola"}'; inv server_me)" '"displayName":"Ana"'

# ── duplicados locales ──
DB=$W/app/data/localify.db
mkdir -p $W/home/Music/Localify/audio/zz
tono $W/home/Music/Localify/audio/zz/A1.opus 200; tono $W/home/Music/Localify/audio/zz/B1.opus 201.5
sqlite3 $DB "
insert into tracks(id,title,title_norm,duration_ms,artist_display,artist_norm) values
 ('A1','Bloody Power Fame','bloody power fame',200000,'Coldrain','coldrain'),
 ('B1','Bloody Power Fame','bloody power fame',201500,'Coldrain','coldrain'),
 ('C1','Bloody Power Fame (Live)','bloody power fame live',200000,'Coldrain','coldrain'),
 ('D1','Bloody Power Fame','bloody power fame',260000,'Coldrain','coldrain');
insert into audio_files(track_id,rel_path,format,source) values ('A1','audio/zz/A1.opus','opus','youtube'),('B1','audio/zz/B1.opus','opus','youtube');
insert into favorites(track_id) values ('B1');
insert into playlists(id,name,name_norm,position) values ('PLX','x','x',1);
insert into playlist_items(id,playlist_id,track_id,position) values ('i1','PLX','A1',1),('i2','PLX','B1',2),('i3','PLX','C1',3);"
ok "fusiona" "$(inv library_merge_duplicates)" '"merged":'
ok "queda una" "$(sqlite3 $DB "select count(*) from tracks where title_norm='bloody power fame' and duration_ms < 210000 and id in ('A1','B1')")" 1
ok "la lista no repite la canción" "$(sqlite3 $DB "select count(*) from playlist_items where playlist_id='PLX' and track_id in ('A1','B1')")" 1
ok "favorito heredado" "$(sqlite3 $DB "select count(*) from favorites where track_id in ('A1','B1')")" 1
ok "un solo fichero de audio" "$(find $W/home/Music/Localify -name 'A1.opus' -o -name 'B1.opus' -o -path '*Coldrain*audio.*' | wc -l)" 1
ok "sigue habiendo la live y la otra duración" "$(sqlite3 $DB "select count(*) from tracks where id in ('C1','D1')")" 2
ok "sin duplicados después" "$(inv library_merge_duplicates)" '"merged":0'
# ── identidad contra el servidor ──
TA=$TB
K=$(sqlite3 $DB "select id from tracks where id in ('A1','B1')")
ok "aportar biblioteca: sube lo que falta" "$(inv server_sync_library '{"offset":0}')" '"uploaded":'
ok "servidor: ahora la tiene" "$(curl -s -H "Authorization: Bearer $TB" "$B/tracks/search?q=bloody")" 'Bloody Power Fame'
ok "aportar otra vez: ya está (por identidad)" "$(inv server_sync_library '{"offset":0}')" '"uploaded":0'
# misma canción con otro id en el servidor: no se duplica en local al buscar ni importar
curl -s -X PUT -H "Authorization: Bearer $TB" -F audio=@$W/a.opus -F ext=opus -F title="Faint" -F artist="Linkin Park" -F duration_ms=162000 -F search_norm="faint linkin park" -F title_norm=faint -F artist_norm="linkin park" $B/tracks/FAINTSRV0001 >/dev/null
sqlite3 $DB "insert into tracks(id,title,title_norm,duration_ms,artist_display,artist_norm) values ('FAINTLOC001','Faint','faint',162500,'Linkin Park','linkin park')"
N0=$(sqlite3 $DB "select count(*) from tracks")
inv search_query '{"q":"faint linkin"}' >/dev/null
ok "búsqueda no crea una copia de la que ya tengo" "$(sqlite3 $DB "select count(*) from tracks where title_norm='faint'")" 1

# ── la nube: playlists automáticas, segundo equipo, y nada de descargar lo que ya hay ──
# la reconciliación con el servidor corre en el every "1s" del backend: se le da tiempo a un tick
poll() { sleep 2.5; }
PA=$(inv playlist_create '{"name":"Auto"}' | tr -d '"')
inv playlist_add_tracks "{\"playlistId\":\"$PA\",\"trackIds\":[\"dQw4w9WgXcQ\"]}" >/dev/null
poll
ok "una playlist nueva sube sola" "$(curl -s -H "Authorization: Bearer $TA" $B/playlists)" '"name":"Auto"'
SID=$(curl -s -H "Authorization: Bearer $TA" $B/playlists | sed 's/.*"id":\([0-9]*\),"name":"Auto".*/\1/')
ok "con sus canciones" "$(curl -s -H "Authorization: Bearer $TA" $B/playlists/$SID)" '"title":"Yellow"'
inv playlist_rename "{\"playlistId\":\"$PA\",\"name\":\"Auto 2\"}" >/dev/null; poll
ok "renombrar se propaga" "$(curl -s -H "Authorization: Bearer $TA" $B/playlists/$SID)" '"name":"Auto 2"'
EID=$(sqlite3 $DB "select id from playlist_items where playlist_id='$PA'")
# segundo equipo: otro HOME, otra base de datos
mkdir -p $W/home2/Music/Localify/audio/zz; cp -r $REPO/app $W/app2; rm -rf $W/app2/data
(cd $W/app2 && HOME=$W/home2 exec $LUX . --port 8796 --no-watch >$W/cl2.log 2>&1) & P3=$!
for i in $(seq 40); do curl -sf -X POST -H 'content-type: application/json' -d '{"cmd":"server_status","args":"{}"}' localhost:8796/api/invoke -o /dev/null && break; sleep 0.3; done
inv2() { curl -s -X POST -H 'content-type: application/json' -d "$(python3 -c 'import json,sys;print(json.dumps({"cmd":sys.argv[1],"args":sys.argv[2]}))' "$1" "${2:-{\}}")" localhost:8796/api/invoke; }
DB2=$W/app2/data/localify.db
tono $W/home2/Music/Localify/audio/zz/LOC1.opus 200.4
# aquí ya tengo "Bloody Power Fame" descargada con OTRO id (y duración parecida)
sqlite3 $DB2 "insert into tracks(id,title,title_norm,duration_ms,artist_display,artist_norm) values('LOC1','Bloody Power Fame','bloody power fame',200400,'Coldrain','coldrain');
insert into audio_files(track_id,rel_path,format,source) values('LOC1','audio/zz/LOC1.opus','opus','youtube')"
ok "equipo 2: se vincula con el código" "$(inv2 server_connect '{"host":"127.0.0.1","port":8794,"code":"abc123"}')" '"paired":true'
PULL=$(inv2 server_pull)
ok "tira de la nube" "$PULL" '"total":'
ok "cuenta lo que ya tenía" "$PULL" '"alreadyHad":1'
ok "NO encola lo que ya tengo (Bloody)" "$(sqlite3 $DB2 "select count(*) from download_jobs j join tracks t on t.id=j.track_id where t.title_norm='bloody power fame'")" 0
ok "NO crea otra copia de lo que ya tengo" "$(sqlite3 $DB2 "select count(*) from tracks where title_norm='bloody power fame'")" 1
ok "sí encola lo que falta (Yellow)" "$(sqlite3 $DB2 "select count(*) from download_jobs j join tracks t on t.id=j.track_id where t.title_norm='yellow'")" 1
ok "el favorito llega a mi pista" "$(sqlite3 $DB2 "select count(*) from favorites where track_id='LOC1'")" 1
ok "trae mis playlists" "$(sqlite3 $DB2 "select count(*) from playlists where name='Auto 2'")" 1
ok "con sus canciones" "$(sqlite3 $DB2 "select count(*) from playlist_items pi join playlists p on p.id=pi.playlist_id where p.name='Auto 2'")" 1
# repetir la descarga de la nube no cambia nada
inv2 server_pull >/dev/null
ok "repetir no duplica" "$(sqlite3 $DB2 "select count(*) from tracks where title_norm='yellow'")" 1
# quitar una canción en el equipo 1 -> llega al 2
inv playlist_remove_entries "{\"playlistId\":\"$PA\",\"entryIds\":[\"$EID\"]}" >/dev/null; poll
ok "quitar canción se propaga al servidor" "$(curl -s -H "Authorization: Bearer $TA" $B/playlists/$SID | grep -o '"tracks":\[[^]]*\]')" '"tracks":[]'
# el tick del equipo 2 llega cuando llega: se espera a que aparezca (hasta ~10 s)
for i in $(seq 20); do [ "$(sqlite3 $DB2 "select count(*) from playlist_items pi join playlists p on p.id=pi.playlist_id where p.name='Auto 2'")" = 0 ] && break; sleep 0.5; done
ok "y llega al equipo 2" "$(sqlite3 $DB2 "select count(*) from playlist_items pi join playlists p on p.id=pi.playlist_id where p.name='Auto 2'")" 0
# borrar la playlist en el equipo 1 -> desaparece en el 2
inv playlist_delete "{\"playlistId\":\"$PA\"}" >/dev/null; poll
ok "las demás siguen en el servidor" "$(curl -s -H "Authorization: Bearer $TA" $B/playlists)" '"name":"x"'
[[ "$(curl -s -H "Authorization: Bearer $TA" $B/playlists)" != *'"name":"Auto 2"'* ]] && ok "ya no está en el servidor" 1 1 || ok "ya no está en el servidor" 0 1
state2=$(curl -s -H "Authorization: Bearer $TA" $B/playlist-tombstones); ok "queda constancia del borrado" "$state2" "$SID"
inv2 server_pull >/dev/null
ok "y se borra en el equipo 2 (no se vuelve a crear)" "$(sqlite3 $DB2 "select count(*) from playlists where name='Auto 2'")" 0
ok "ni resucita en el servidor" "$(curl -s -H "Authorization: Bearer $TA" $B/playlists | grep -c '"name":"Auto 2"')" 0

# ── servidor reinstalado en la misma dirección (otro código): los ids de playlist viejos ya son de
# otras playlists. Al volver a vincular no se mezclan nombres/canciones ni se duplican.
PX=$(sqlite3 $DB "select id from playlists where name='x'")
kill $P1; wait $P1 2>/dev/null; rm -rf $W/srv/data
(cd $W/srv && SERVERIFY_CODE=def456 JWT_SECRET=e2e-secret-0123456789 exec $LUX server.lux --port 8794 >>$W/srv.log 2>&1) & P1=$!
for i in $(seq 60); do curl -sf localhost:8794/api/info >/dev/null && break; sleep 0.3; done
TZ=$(curl -s -X POST -H 'content-type: application/json' -d '{"code":"def456","deviceId":"seed0001","name":"Seed","platform":"test"}' $B/pair | sed 's/.*"token":"\([^"]*\)".*/\1/')
for n in Z1 Z2 Z3; do curl -s -X POST -H "Authorization: Bearer $TZ" -H 'content-type: application/json' -d "{\"name\":\"$n\"}" $B/playlists >/dev/null; done
ok "revincular con el servidor nuevo" "$(inv server_connect '{"host":"127.0.0.1","port":8794,"code":"def456"}')" '"paired":true'
poll; poll
ok "mi playlist conserva su nombre" "$(sqlite3 $DB "select name from playlists where id='$PX'")" x
ok "las del servidor llegan aparte" "$(sqlite3 $DB "select count(*) from playlists where name in ('Z1','Z2','Z3')")" 3
ok "sin duplicados" "$(sqlite3 $DB "select count(*) from playlists where name='x'")" 1
ok "y se sube al servidor nuevo" "$(curl -s -H "Authorization: Bearer $TZ" $B/playlists)" '"name":"x"'

ok "desvincular" "$(inv server_disconnect; inv server_status)" '"paired":false'
ok "servidor caído no rompe la búsqueda" "$(kill $P1; sleep 0.5; inv search_query '{"q":"yellow"}')" '"queryId"'
((fail)) && { tail -15 $W/cl.log | grep -v warning; echo "--- equipo 2:"; grep -v warning $W/cl2.log | tail -8; exit 1; }; echo "todo ok"
