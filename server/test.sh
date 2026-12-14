#!/usr/bin/env bash
# E2E del servidor personal: arranca uno limpio en un directorio temporal y ejercita la API.
#   server/test.sh [ruta-al-binario-lux]
cd "$(dirname "$0")"
LUX=${1:-../build/vendor/lux/lux}; PORT=${PORT:-8792}; B=http://127.0.0.1:$PORT/api
W=$(mktemp -d); cp server.lux "$W/"; trap 'kill $PID 2>/dev/null; rm -rf "$W"' EXIT
# versión exigida: todo curl la manda (via .curlrc); `curl -q` lo ignora para probar el rechazo
printf 'header = "X-Localify-Version: 9.9.9"\n' > "$W/.curlrc"; export CURL_HOME="$W"
LUXBIN=$(realpath "$LUX")
arrancar() { (cd "$W" && SERVERIFY_VERSION=9.9.9 SERVERIFY_CODE=$1 JWT_SECRET=test-secret-0123456789 exec "$LUXBIN" server.lux --no-watch --port $PORT >>"$W/log" 2>&1) & PID=$!
  for i in $(seq 50); do curl -sf $B/info >/dev/null && break; sleep 0.2; done; }
arrancar abc123
fail=0; ok() { if [[ "$2" == *"$3"* ]]; then echo "  ok    $1"; else echo "  FAIL  $1: got [$2] want [$3]"; fail=1; fi; }
j() { curl -s -X "$1" -H 'Content-Type: application/json' ${T:+-H "Authorization: Bearer $T"} "${@:3}" -d "$2" -w ' %{http_code}'; }
g() { curl -s -H "Authorization: Bearer $T" -w ' %{http_code}' "$@"; }
tok() { sed 's/.*"token":"\([^"]*\)".*/\1/'; }

ok info "$(curl -s $B/info)" '"personal":true'
ok "info dice la versión" "$(curl -s $B/info)" '"appVersion":"9.9.9"'
ok "otra versión: no entra" "$(curl -q -s -X POST -H 'Content-Type: application/json' -H 'X-Localify-Version: 9.9.8' -d '{"code":"abc123","deviceId":"pc1"}' -w ' %{http_code}' $B/pair)" '"serverVersion":"9.9.9"} 426'
ok "sin token" "$(curl -s -o /dev/null -w %{http_code} $B/me)" 401
ok "código malo" "$(j POST '{"code":"nope","deviceId":"pc1"}' $B/pair)" 401
ok "equipo inválido" "$(j POST '{"code":"abc123","deviceId":"../x"}' $B/pair)" 400
TA=$(j POST '{"code":"abc123","deviceId":"pc1","name":"PC","platform":"desktop"}' $B/pair | tok)
TB=$(j POST '{"code":"ABC123","deviceId":"movil1","name":"Móvil","platform":"android"}' $B/pair | tok)
T=$TA; ok "vinculado" "$(g $B/me)" '200'
ok "editar perfil" "$(j PUT '{"displayName":"Ana","bio":"hola"}' $B/me)" 204
T=$TB; ok "el perfil es el mismo en todos los equipos" "$(g $B/me)" '"displayName":"Ana"'
ok "equipos" "$(g $B/devices)" '"name":"Móvil"'

# ── biblioteca: carpeta por canción ──
T=$TA; head -c 20000 /dev/urandom > "$W/a.opus"
up() { curl -s -X PUT -H "Authorization: Bearer $T" -F audio=@"$W/a.opus" -F ext=opus -F title="$2" -F artist="$3" -F album=Parachutes -F duration_ms=266000 -F search_norm="yellow coldplay parachutes" -F title_norm=yellow -F artist_norm=coldplay ${4:+-F replace=1} -w ' %{http_code}' $B/tracks/$1; }
ok "subida" "$(up dQw4w9WgXcQ Yellow Coldplay)" '201'
ok "carpeta Artista/Título con audio y meta" "$(ls "$W/data/library/Coldplay/Yellow" | tr '\n' ' ')" 'audio.opus meta.json'
ok "meta.json" "$(cat "$W/data/library/Coldplay/Yellow/meta.json")" '"title":"Yellow"'
ok "subida repetida" "$(up dQw4w9WgXcQ Yellow Coldplay)" '"stored":false'
ok "duplicado por identidad" "$(up otroId Yellow Coldplay)" '"duplicate":true'
ok "sustituir audio sube rev" "$(up dQw4w9WgXcQ Yellow Coldplay 1)" '"rev":2'
ok "nombres raros quedan seguros" "$(curl -s -X PUT -H "Authorization: Bearer $T" -F audio=@"$W/a.opus" -F ext=opus -F 'title=../A/B: c?' -F 'artist=..' -F title_norm=raro -F artist_norm=x -w ' %{http_code}' $B/tracks/raro1)" 201
ok "  ...dentro de library" "$(ls "$W/data/library/Unknown artist")" 'A_B_ c_'
ok "match" "$(j POST '{"items":[{"id":"x1","titleNorm":"yellow","artistNorm":"coldplay","durationMs":266000}]}' $B/tracks/match)" '"serverId":"dQw4w9WgXcQ","ext":"opus","rev":2'
ok "búsqueda" "$(g "$B/tracks/search?q=coldplay%20yell")" dQw4w9WgXcQ
curl -s -H "Authorization: Bearer $T" $B/tracks/dQw4w9WgXcQ/audio | cmp -s - "$W/a.opus" && ok "descarga idéntica" 1 1 || ok "descarga idéntica" 0 1
head -c 3000 /dev/urandom > "$W/c.jpg"
ok "portada" "$(curl -s -o /dev/null -w %{http_code} -X PUT -H "Authorization: Bearer $T" -F cover=@"$W/c.jpg" $B/tracks/dQw4w9WgXcQ/covers/cover-16x9-1280.jpg)" 204
ok "portada: nombre inválido" "$(curl -s -o /dev/null -w %{http_code} -X PUT -H "Authorization: Bearer $T" -F cover=@"$W/c.jpg" $B/tracks/dQw4w9WgXcQ/covers/audio.opus)" 400
ok "portadas listadas" "$(g $B/tracks/dQw4w9WgXcQ/covers)" '"name":"cover-16x9-1280.jpg"'
ok "portada pública (Discord)" "$(curl -s -o /dev/null -w %{http_code} $B/pub/cover/dQw4w9WgXcQ)" 404
curl -s -o /dev/null -X PUT -H "Authorization: Bearer $T" -F cover=@"$W/c.jpg" $B/tracks/dQw4w9WgXcQ/covers/cover.jpg
ok "portada pública con cover.jpg" "$(curl -s -o /dev/null -w %{http_code} $B/pub/cover/dQw4w9WgXcQ)" 200
ok "alta en biblioteca" "$(j PUT '{"items":[{"id":"x1","titleNorm":"yellow","artistNorm":"coldplay","durationMs":266000,"favorite":true},{"id":"falta","titleNorm":"zz"}]}' $B/library)" '"missing":["falta"]'
ok "biblioteca" "$(g $B/library)" '"favorite":true,"rev":2'
ok "no se borra lo que está en la biblioteca" "$(j DELETE '' $B/tracks/dQw4w9WgXcQ)" 409
ok "metadatos" "$(j PUT '{"title":"Yellow (Live)","artist":"Coldplay","titleNorm":"yellow live","artistNorm":"coldplay"}' $B/tracks/dQw4w9WgXcQ/meta)" 204
ok "  ...meta.json al día" "$(cat "$W/data/library/Coldplay/Yellow/meta.json")" 'Yellow (Live)'
ok "borrar pista fuera de la biblioteca" "$(j DELETE '' $B/tracks/raro1)" 204
ok "  ...y su carpeta" "$(ls "$W/data/library/Unknown artist" | wc -l)" 0

# ── historial y playlists ──
ok "historial: subir" "$(j POST '{"items":[{"id":"dQw4w9WgXcQ","playedAt":'$(date +%s)',"completed":true,"msPlayed":180000}]}' $B/plays)" '"stored":1'
ok "tiempo escuchado" "$(g $B/me)" '"listenedMs":180000'
ok "crear playlist" "$(j POST '{"name":"Mix","tracks":[{"id":"dQw4w9WgXcQ","title":"Yellow"},{"id":"zzzzzzzzzzz","title":"Otra"}]}' $B/playlists)" '"id":1'
T=$TB; D=$(g $B/playlists/1); ok "el otro equipo la ve" "$D" '"available":true'; ok "no disponible" "$D" '"available":false'
ok "portada de playlist" "$(curl -s -o /dev/null -w %{http_code} -X PUT -H "Authorization: Bearer $T" -F cover=@"$W/c.jpg" $B/playlists/1/cover)" 204
ok "borrar playlist" "$(j DELETE '' $B/playlists/1)" 204
ok "lápida" "$(g $B/playlist-tombstones)" '[1]'

# ── reproducción: una canción, suena en el equipo activo ──
S='{"track":{"id":"dQw4w9WgXcQ"},"positionMs":0,"playing":true}'
T=$TA; ok "primer equipo que suena es el activo" "$(j PUT '{"trackKey":"yellow|coldplay","state":'"$S"'}' $B/playback)" '"activeDevice":"pc1"'
T=$TB; ok "el móvil controla sin quitarle el sonido" "$(j PUT '{"trackKey":"yellow|coldplay","state":'"$S"'}' $B/playback)" '"activeDevice":"pc1"'
ok "fin de canción de un equipo no activo: ignorado" "$(j PUT '{"kind":"auto","after":"yellow|coldplay","trackKey":"b","state":'"$S"'}' $B/playback)" '"ignored":true'
ok "transferir al móvil" "$(j PUT '{"activeDevice":"movil1","trackKey":"yellow|coldplay","state":'"$S"'}' $B/playback)" '"activeDevice":"movil1"'
T=$TA; R=$(g "$B/playback?since=0"); ok "estado" "$R" '"activeName":"Móvil","activeOnline":true'
REV=$(sed 's/.*"rev":\([0-9]*\).*/\1/' <<<"$R")
ok "sin cambios: 204" "$(g -o /dev/null "$B/playback?since=$REV&wait=1")" 204
(sleep 1; curl -s -o /dev/null -X PUT -H 'Content-Type: application/json' -H "Authorization: Bearer $TB" -d '{"trackKey":"x","state":{}}' $B/playback) &
t0=$(date +%s); R=$(g "$B/playback?since=$REV&wait=10"); t1=$(date +%s)
ok "espera larga: responde al cambiar" "$((t1 - t0 < 5))" 1

# ── desvincular y cambiar el código ──
T=$TA; ok "desvincular el móvil" "$(j DELETE '' $B/devices/movil1)" 204
T=$TB; ok "  ...su token ya no vale" "$(g -o /dev/null $B/me)" 401
kill $PID; wait $PID 2>/dev/null; arrancar otro999
T=$TA; ok "código cambiado: todos fuera" "$(g -o /dev/null $B/me)" 401
ok "con el código nuevo vuelve a entrar" "$(j POST '{"code":"otro999","deviceId":"pc1"}' $B/pair)" 201
ok "los datos siguen ahí" "$(ls "$W/data/library/Coldplay/Yellow")" 'audio.opus'
((fail)) && { echo; tail -5 "$W/log"; exit 1; }; echo "todo ok"
