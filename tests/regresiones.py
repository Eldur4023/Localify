#!/usr/bin/env python3
"""Regresiones del backend: aleatorio, "anterior", biblioteca paginada, papelera, editor, volumen,
descargas y temporizador. Todo en un directorio temporal, sin sonido.

    python3 tests/regresiones.py [build/app-headless]
"""
import http.client
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import e2e_audio as e
from e2e_audio import check, esperar

N = 220


def multipart(campos, fichero):
    b = "limiteXYZ"
    out = b"".join(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in campos.items())
    out += f'--{b}\r\nContent-Disposition: form-data; name="audio"; filename="edit.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode()
    return out + fichero + f"\r\n--{b}--\r\n".encode(), f"multipart/form-data; boundary={b}"


def post(s, ruta, cuerpo=b"", tipo="application/json"):
    c = http.client.HTTPConnection("127.0.0.1", s.port, timeout=30)
    c.request("POST", ruta, cuerpo, {"Content-Type": tipo})
    r = c.getresponse()
    return r.status, json.loads(r.read() or b"null")


def duracion(ruta):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", ruta], capture_output=True, text=True)
    return float(r.stdout)


def main():
    tmp = tempfile.mkdtemp(prefix="localify-reg-")
    try:
        shutil.copytree(os.path.join(e.ROOT, "app"), os.path.join(tmp, "app"), ignore=shutil.ignore_patterns("data"))
        lib = os.path.join(tmp, "lib")
        s = e.Server(tmp)
        db = sqlite3.connect(os.path.join(tmp, "app", "data", "localify.db"), timeout=10, isolation_level=None)
        x = db.execute
        uno = lambda q, *a: (x(q, a).fetchone() or [None])[0]
        x("insert into settings(key, value) values('library_path', ?)", (lib,))
        x("insert into albums(id, title, title_norm) values('alb', 'Album', 'album')")
        x("insert into playlists(id, name) values('pl', 'Lista')")
        ids = ["T%010d" % i for i in range(N)]
        for i, t in enumerate(ids):
            x("insert into tracks(id, title, title_norm, album_id, duration_ms, track_number, artist_display, artist_norm) values(?,?,?,?,60000,?,'Art','art')",
              (t, f"P{i:03}", f"p{i:03}", "alb" if i < 20 else None, i + 1))
            if i < 20:
                e.wav(f"{lib}/audio/T0/{t}.wav", 4 if i < 2 else 1, 440)
            x("insert into audio_files(track_id, rel_path, format) values(?,?,'wav')", (t, f"audio/T0/{t}.wav"))
        x("insert into tracks(id, title, title_norm, duration_ms) values('CATALOGO001', 'A', 'a', 1000)")   # solo caché del catálogo
        s.stop()
        s = e.Server(tmp)
        I = s.invoke
        actual = lambda: I("player_get_state")["track"]["id"]

        print("Canciones: todas las páginas")
        vistas, cursor = [], None
        while True:
            r = I("library_tracks", {"filter": {}, "sort": "titleAsc", "page": {"offset": 0, "limit": 100, "cursor": cursor}})
            vistas += [i["id"] for i in r["items"]]
            cursor = r["nextCursor"]
            if cursor is None:
                break
        check(vistas == ids, f"vistas {len(vistas)} de {N}, distintas {len(set(vistas))}")
        I("player_play_track", {"trackId": ids[0], "context": {"kind": "library", "sort": "titleAsc"}})
        check(I("player_next")["track"]["id"] == ids[1], "la cola no sigue el orden de la vista")
        check("CATALOGO001" not in uno("select context_queue from player_state"), "la cola lleva pistas que no son de la biblioteca")

        print("aleatorio: todas una vez, se empiece donde se empiece")
        ctx = {"kind": "album", "id": "alb"}

        def recorrer():
            out = [actual()]
            for _ in range(40):
                st = I("player_next")
                if st["status"] != "playing":
                    break
                out.append(st["track"]["id"])
            return out
        I("player_set_shuffle", {"enabled": True})
        for k in (0, 10, 19):
            I("player_play_track", {"trackId": ids[k], "context": ctx})
            o = recorrer()
            check(o[0] == ids[k] and sorted(o) == ids[:20], f"desde {k}: {len(o)} sonadas, {len(set(o))} distintas")
        I("player_set_shuffle", {"enabled": False})
        I("player_play_track", {"trackId": ids[5], "context": ctx})
        I("player_set_shuffle", {"enabled": True})
        o = recorrer()
        check(sorted(o) == ids[:20], f"al activarlo sonando: {len(set(o))} distintas de {len(o)}")
        I("player_set_shuffle", {"enabled": False})

        print("anterior, tras una canción de la cola de usuario")
        I("player_play_track", {"trackId": ids[5], "context": ctx})
        I("queue_add_last", {"trackIds": [ids[15]]})
        check(I("player_next")["track"]["id"] == ids[15], "next no tomó la de la cola")
        check(I("player_previous")["track"]["id"] == ids[5], "anterior no vuelve a la 5")
        check(I("player_previous")["track"]["id"] == ids[4], "y después, a la 4")

        print("una pista que no se puede abrir se salta")
        with open(f"{lib}/audio/T0/{ids[7]}.wav", "wb") as f:
            f.write(b"basura" * 100)
        I("player_play_track", {"trackId": ids[7], "context": ctx})
        esperar(lambda: actual() != ids[7], 8, "salta la ilegible")
        check(I("player_get_state")["status"] == "playing", "tras saltar no suena")

        print("temporizador: parar al acabar la canción")
        I("player_play_track", {"trackId": ids[9], "context": ctx})
        check(I("sleep_set", {"mode": "track"})["sleep"] == "track", "no se anota")
        esperar(lambda: actual() == ids[10], 6, "acaba la 9")
        st = I("player_get_state")
        check(st["status"] == "paused" and st["sleep"] == "", f"debía quedarse en pausa: {st['status']}")

        print("editor: sobrescribir, volver a editar y restaurar la original")
        corto = os.path.join(tmp, "corto.wav")
        e.wav(corto, 2, 300)
        datos = open(corto, "rb").read()
        guardar = lambda t, modo, titulo="": post(s, "/api/editor/save/" + t, *multipart({"mode": modo, "title": titulo}, datos))
        for _ in range(2):
            st, r = guardar(ids[0], "overwrite")
            check(st == 200 and r["durationMs"] == 2000, f"sobrescribir: {st} {r}")
        audio = lambda t: os.path.join(lib, uno("select rel_path from audio_files where track_id = ?", t))
        check(json.loads(s.get("/api/editor/info/" + ids[0])[1])["hasOriginal"], "no se guardó la original")
        check(abs(duracion(audio(ids[0])) - 2) < .05, "el audio no es el editado")
        check(post(s, "/api/editor/restore/" + ids[0])[0] == 200, "restaurar")
        check(abs(duracion(audio(ids[0])) - 4) < .05 and uno("select duration_ms from tracks where id = ?", ids[0]) in (4000, 60000), "no volvió la original")
        check(not json.loads(s.get("/api/editor/info/" + ids[0])[1])["hasOriginal"], "sigue habiendo original")

        print("editor: una copia con el mismo título no se confunde con la original")
        x("update tracks set duration_ms = 2500 where id = ?", (ids[2],))
        st, copia = guardar(ids[2], "new", "P002")
        check(copia["title"] == "P002 (edit)", f"título de la copia: {copia}")

        print("papelera: descarga y canción entera, ida y vuelta")
        r = I("library_delete_download", {"trackId": copia["trackId"]})
        check(r["trashId"] and uno("select count(*) from audio_files where track_id = ?", copia["trackId"]) == 0, "no se borró")
        I("trash_restore", {"id": r["trashId"]})
        check(os.path.isfile(audio(copia["trackId"])), "el audio no volvió")
        t = ids[3]
        x("insert into favorites(track_id) values(?)", (t,))
        x("insert into playlist_items(id, playlist_id, track_id, position) values('i1', 'pl', ?, 1)", (t,))
        r = I("library_delete_track", {"trackId": t})
        check(uno("select count(*) from tracks where id = ?", t) == 0, "la canción sigue")
        check(len(I("trash_list")) == 1, "la papelera no la enseña")
        I("trash_restore", {"id": r["trashId"]})
        check(uno("select count(*) from favorites where track_id = ?", t) == 1 and uno("select track_id from playlist_items where id = 'i1'") == t
              and os.path.isfile(audio(t)), "no volvió entera")
        check(I("trash_list") == [], "la papelera no quedó vacía")
        I("library_delete_download", {"trackId": t})
        check(I("trash_empty") == 1 and os.listdir(f"{lib}/.trash") == [], "vaciar la papelera")

        print("igualar volumen: se mide y se aplica")
        aj = I("settings_get")["audio"]
        I("settings_patch", {"patch": {"audio": {**aj, "normalize": True}}})
        esperar(lambda: uno("select count(*) from audio_files where gain_db is not null and gain_db < -0.5") or None, 20, "ninguna canción medida")

        print("descargas: un vídeo elegido a mano; cancelar")
        x("insert into tracks(id, title, title_norm, duration_ms, artist_display, artist_norm) values('SINAUDIO00000000', 'Sin', 'sin', 1000, 'Art', 'art')")
        x("insert into download_jobs(track_id, state, last_error, attempts) values('SINAUDIO00000000', 'failed', 'download.bot_check', 3)")
        l = I("downloads_list")
        check(len(l) == 1 and l[0]["lastError"] == "download.bot_check", f"lista: {l}")
        I("downloads_cancel", {"trackId": "SINAUDIO00000000"})
        check(I("downloads_list") == [], "cancelar no la quita")

        print("vaciar descargas respeta las importadas y las creadas")
        I("library_wipe_downloads")
        check(uno("select count(*) from audio_files") == 1 and os.path.isfile(audio(copia["trackId"])), "se llevó la copia propia")

        malos = [l for l in s.log if "error" in l.lower() and ids[7] not in l]
        check(not malos, "el log trae errores:\n    " + "\n    ".join(malos[:8]))
        s.stop()
    finally:
        for srv in e.ACTIVOS:
            if srv.proc.poll() is None:
                srv.stop()
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%s" % (f"{len(e.fallos)} FALLO(S)" if e.fallos else "todo bien"))
    sys.exit(1 if e.fallos else 0)


if __name__ == "__main__":
    main()
