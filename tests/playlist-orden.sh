#!/usr/bin/env bash
# Playlist ordenada por columna: páginas, cola de reproducción y exportar nombres.
#   tests/playlist-orden.sh [ruta-al-binario-lux]
[ -z "$E2E_NETNS" ] && command -v unshare >/dev/null && exec env E2E_NETNS=1 unshare -rn bash -c 'ip link set lo up && exec bash "$0" "$@"' "$0" "$@"
REPO=$(cd "$(dirname "$0")/.." && pwd); LUX=$(realpath "${1:-$REPO/build/vendor/lux/lux}")
W=$(mktemp -d); trap 'kill $P 2>/dev/null; rm -rf "$W"' EXIT; cp -r $REPO/app $W/app; rm -rf $W/app/data
(cd $W/app && HOME=$W LUX_LOCALIFY_MOBILE=1 exec $LUX . --port 8799 --no-watch >$W/log 2>&1) & P=$!
for i in $(seq 60); do curl -sf localhost:8799/api/ready >/dev/null && break; kill -0 $P 2>/dev/null || { echo "  FAIL  no arrancó"; grep -A3 error $W/log; exit 1; }; sleep 0.2; done
python3 - $W/app/data/localify.db <<'P'
import json,sqlite3,sys,urllib.request
c=sqlite3.connect(sys.argv[1],timeout=5)
c.execute("insert into albums(id,title,title_norm) values('a1','Zeta','zeta'),('a2','Alfa','alfa')")
for i,(id,t,ar,al,ms) in enumerate([('T1','Beta','Zoe','a1',300),('T2','Alba','Ana','a2',100),('T3','Casa','Mia',None,200)]):
    c.execute("insert into tracks(id,title,title_norm,artist_display,artist_norm,album_id,duration_ms) values(?,?,?,?,?,?,?)",(id,t,t.lower(),ar,ar.lower(),al,ms))
    if i==0: c.execute("insert into playlists(id,name,name_norm) values('p','P','p')")
    c.execute("insert into playlist_items(id,playlist_id,track_id,position) values(?,'p',?,?)",('e'+id,id,i+1))
c.commit()
def inv(cmd,**a):
    q=urllib.request.Request("http://localhost:8799/api/invoke",json.dumps({"cmd":cmd,"args":json.dumps(a)}).encode(),{"content-type":"application/json"})
    b=urllib.request.urlopen(q,timeout=10).read(); return json.loads(b) if b else None
mal=0
def ok(n,g,w):
    global mal; mal|=g!=w; print(("  ok    " if g==w else "  FAIL  ")+n,"" if g==w else f"{g} != {w}")
def ver(s,l=100,o=0): return "".join(e["track"]["id"][1] for e in inv("playlist_detail",playlistId="p",page={"limit":l,"offset":o},sort=s)["entries"])
for s,w in {"":"123","title":"213","-title":"312","artist":"231","-artist":"132","album":"213","-album":"123","duration":"231","-duration":"132","x; drop":"123"}.items(): ok(f"orden [{s}]",ver(s),w)
ok("segunda página ordenada",ver("title",2,2),"3")
ok("exportar",inv("playlist_export",playlistId="p",sort="title")["text"],"Ana - Alba\nZoe - Beta\nMia - Casa\n")
inv("player_play_track",trackId="T2",context={"kind":"playlist","id":"p","sort":"title"})
cola=c.execute("select context_queue from player_state").fetchone()[0]
ok("la cola sigue el orden visto",[x for x in json.loads(cola)],["T2","T1","T3"])
sys.exit(mal)
P
