#!/usr/bin/env bash
# Reproducción sincronizada (modo Spotify Connect): dos equipos (A y B) vinculados al mismo
# servidor personal. Una sola reproducción: suena en el equipo activo y los demás la controlan.
#   tests/sync-e2e.sh [ruta-al-binario-lux]
# sin red (solo localhost): que YouTube no se cuele en las búsquedas ni en las descargas
[ -z "$E2E_NETNS" ] && command -v unshare >/dev/null && exec env E2E_NETNS=1 unshare -rn bash -c 'ip link set lo up && exec bash "$0" "$@"' "$0" "$@"
REPO=$(cd "$(dirname "$0")/.." && pwd); LUX=$(realpath "${1:-$REPO/build/vendor/lux/lux}")
W=$(mktemp -d); trap 'kill $P1 $P2 $P3 2>/dev/null; rm -rf "$W"' EXIT
mkdir -p $W/srv $W/ha $W/hb; cp $REPO/server/server.lux $W/srv/
printf 'header = "X-Localify-Version: %s"\n' "$(tr -d '[:space:]' < $REPO/app/version.txt)" > $W/.curlrc; export CURL_HOME=$W
(cd $W/srv && SERVERIFY_CODE=abc123 JWT_SECRET=e2e-secret-0123456789 exec $LUX server.lux --port 8794 >$W/srv.log 2>&1) & P1=$!
for X in a b; do cp -r $REPO/app $W/app$X; rm -rf $W/app$X/data; done
(cd $W/appa && HOME=$W/ha exec $LUX . --port 8795 --no-watch >$W/a.log 2>&1) & P2=$!
(cd $W/appb && HOME=$W/hb exec $LUX . --port 8796 --no-watch >$W/b.log 2>&1) & P3=$!
for i in $(seq 80); do curl -sf localhost:8794/api/info >/dev/null && curl -sf -X POST -H 'content-type: application/json' -d '{"cmd":"server_status","args":"{}"}' localhost:8795/api/invoke -o /dev/null && curl -sf -X POST -H 'content-type: application/json' -d '{"cmd":"server_status","args":"{}"}' localhost:8796/api/invoke -o /dev/null && break; sleep 0.3; done
inv() { curl -s -X POST -H 'content-type: application/json' -d "$(python3 -c 'import json,sys;print(json.dumps({"cmd":sys.argv[2],"args":sys.argv[3]}))' x "$2" "${3:-{\}}")" localhost:$1/api/invoke; }
# la foto que reciben las ventanas por SSE (la primera, al conectar)
snap() { curl -sN --max-time 1 localhost:$1/api/events/stream | grep -m1 '^data:'; }
fail=0; ok() { if [[ "$2" == *"$3"* ]]; then echo "  ok    $1"; else echo "  FAIL  $1: got [${2:0:400}] want [$3]"; fail=1; fi; }
ok "código malo" "$(inv 8795 server_connect '{"host":"127.0.0.1","port":8794,"code":"nope"}')" server_bad_code
ok "vincular A" "$(inv 8795 server_connect '{"host":"127.0.0.1","port":8794,"code":"abc123"}')" '"paired":true'
ok "vincular B" "$(inv 8796 server_connect '{"host":"127.0.0.1","port":8794,"code":"abc123"}')" '"paired":true'
inv 8796 server_rename_device '{"name":"Equipo B"}' >/dev/null
DA=$(inv 8795 server_status | python3 -c 'import json,sys;print(json.load(sys.stdin)["deviceId"])')
DB=$(inv 8796 server_status | python3 -c 'import json,sys;print(json.load(sys.stdin)["deviceId"])')
ok "equipos listados" "$(inv 8795 server_devices)" '"name":"Equipo B"'
q() { python3 -c 'import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("pragma busy_timeout=5000");r=c.execute(sys.argv[2]).fetchall();c.commit();print(r)' "$@"; }
for X in a b; do q $W/app$X/data/localify.db "insert into tracks(id,title,title_norm,duration_ms,artist_display,artist_norm) values ('TRK1','Yellow','yellow',266000,'Coldplay','coldplay'),('TRK2','Clocks','clocks',250000,'Coldplay','coldplay')" >/dev/null; done
echo "-- A reproduce: A pasa a ser el equipo activo --"
inv 8795 player_play_track '{"trackId":"TRK1","context":{"kind":"search","query":"","trackIds":["TRK1","TRK2"]}}' >/dev/null
sleep 3
ok "B ve la pista" "$(inv 8796 player_get_state)" '"title":"Yellow"'
ok "B la ve sonando" "$(inv 8796 player_get_state)" '"status":"playing"'
ok "B sabe que suena en A" "$(snap 8796)" "\"deviceId\":\"$DA\""
ok "B no la hace sonar" "$(snap 8796)" '"here":false'
ok "A es el activo" "$(snap 8795)" '"here":true'
echo "-- B pausa (control remoto) --"
inv 8796 player_pause >/dev/null; sleep 2.5
ok "A pausado por B" "$(inv 8795 player_get_state)" '"status":"paused"'
ok "A sigue activo" "$(snap 8795)" '"here":true'
inv 8796 player_resume >/dev/null; sleep 2.5
ok "B reanuda A" "$(inv 8795 player_get_state)" '"status":"playing"'
echo "-- B siguiente --"
inv 8796 player_next >/dev/null; sleep 2.5
ok "A en Clocks" "$(inv 8795 player_get_state)" '"title":"Clocks"'
echo "-- A seek 100s --"
inv 8795 player_seek '{"positionMs":100000}' >/dev/null; sleep 2.5
ok "B posición ~100s" "$(inv 8796 player_get_state | python3 -c 'import json,sys;p=json.load(sys.stdin)["positionMs"];print("POS_OK" if 99000<=p<=106000 else "POS_BAD %d"%p)')" POS_OK
echo "-- B informa fin de canción: no manda (no es el activo) --"
CB=$(inv 8796 player_get_state | python3 -c 'import json,sys;print(json.load(sys.stdin)["cue"])')
inv 8796 player_ended "{\"cue\":$CB}" >/dev/null; sleep 2.5
ok "A sigue en Clocks" "$(inv 8795 player_get_state)" '"title":"Clocks"'
echo "-- transferir a B --"
inv 8795 server_transfer "{\"deviceId\":\"$DB\"}" >/dev/null; sleep 3
ok "B activo" "$(snap 8796)" '"here":true'
ok "A ya no suena aquí" "$(snap 8795)" '"here":false'
ok "A ve el nombre del activo" "$(snap 8795)" '"name":"Equipo B"'
ok "sigue la misma canción" "$(inv 8796 player_get_state)" '"title":"Clocks"'
ok "B en ~100s" "$(inv 8796 player_get_state | python3 -c 'import json,sys;p=json.load(sys.stdin)["positionMs"];print("POS_OK" if 99000<=p<=115000 else "POS_BAD %d"%p)')" POS_OK
ok "servidor: activo B" "$(inv 8795 server_devices | python3 -c 'import json,sys;d=json.load(sys.stdin)["devices"];print([x["deviceId"] for x in d if x["active"]])')" "$DB"
echo "-- desvincular B --"
inv 8796 server_disconnect >/dev/null; sleep 1
ok "B sin vincular" "$(inv 8796 server_status)" '"paired":false'
[[ "$(inv 8795 server_devices)" != *"$DB"* ]] && ok "B fuera de la lista" 1 1 || ok "B fuera de la lista" 0 1
echo "-- logs de error --"; grep -i "error\|panic\|fail" $W/a.log $W/b.log $W/srv.log | grep -v "lux: warning" | head
[ $fail = 0 ] && echo TODO-OK || echo HAY-FALLOS
