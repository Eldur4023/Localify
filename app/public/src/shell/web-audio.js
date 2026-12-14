/**
 * Reproducción por `<audio>` del WebView — solo en el móvil.
 *
 * En escritorio el motor nativo (audio_engine.cpp) es quien suena y quien
 * manda la posición; en el shell Android esos hooks no existen y quien suena
 * tiene que ser el propio WebView. Este módulo se activa solo si
 * `/api/capabilities` dice `mobile` y traduce en los dos sentidos:
 *
 *   backend → <audio>   trackChanged (src), playStatusChanged (play/pause),
 *                       volumeChanged (volumen); seek fino vía el gancho
 *                       `window.__localifyWebAudio.seek()` que llama
 *                       client.js antes de mandar el comando al backend
 *   <audio> → backend   "ended" (para que la cola avance: sin motor el
 *                       backend jamás se entera de que acabó la pista) y la
 *                       posición cada pocos segundos (ídem: audio.status()
 *                       no sabe nada allí)
 *
 * Además: MediaSession (título/artista en la pantalla de bloqueo) y el
 * servicio en primer plano vía `AndroidBridge` (que el proceso no muera —y
 * con él la música— al pasar a segundo plano).
 */

import { alRecibir, emitirLocal } from "../ipc/events.js";
import { player, server } from "../ipc/client.js";
import { dispositivoDeReproduccion } from "../ipc/transport.js";

/** Arranca el shim si hace falta. Lo llama main.js tras montar la UI. */
export async function arrancarAudioWeb() {
	let caps;
	try {
		caps = await fetch("/api/capabilities").then((r) => r.json());
	} catch {
		return; // sin capabilities no hay shim: el motor nativo manda
	}
	if (!caps?.mobile) return;

	const audio = new Audio();
	audio.preload = "auto";
	let quererSonar = false;
	let pistaActual = "";
	// suena en otro equipo (Serverify): este <audio> calla; la cola y los controles siguen aquí
	let remoto = dispositivoDeReproduccion()?.here === false;
	const debeSonar = () => quererSonar && !remoto;

	// Fuente de una pista: URL del servidor si se escucha por streaming, o el fichero local.
	const cargarPista = async (id) => {
		let src = `/audio/${encodeURIComponent(id)}`;
		try {
			const r = await fetch(`/api/stream-url/${encodeURIComponent(id)}`).then((x) => x.json());
			if (r?.url) src = r.url;
		} catch {
			// sin respuesta: el fichero local
		}
		if (id === pistaActual) audio.src = src;
	};

	const informar = (cuerpo) => {
		void fetch("/api/player/media-event", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(cuerpo)
		}).catch(() => {});
	};

	// Posición del <audio> en ms, o null mientras no hay metadatos (tras
	// cambiar `src`, `currentTime` todavía no significa nada).
	const posicionMs = () => (audio.readyState >= 1 ? Math.round((audio.currentTime || 0) * 1000) : null);
	const emitirPosicion = () => {
		const ms = posicionMs();
		if (ms === null) return;
		emitirLocal("positionTick", {
			positionMs: ms,
			durationMs: Math.round((audio.duration || 0) * 1000)
		});
	};
	// `force`: pausa/salto; el backend guarda la posición exacta y actualiza
	// las estadísticas sin esperar al informe periódico.
	const informarPosicion = (force = false) => {
		const ms = posicionMs();
		if (ms === null || !pistaActual) return;
		informar({ type: "position", ms, trackId: pistaActual, force });
	};

	// ── MediaSession nativa (AndroidBridge.setMedia): el WebView no publica la
	// suya al sistema, así que pantalla de bloqueo, notificación, auriculares y
	// coche se alimentan desde aquí ──
	let meta = { title: "", artist: "", durationMs: 0 };
	const puente = window.AndroidBridge;
	const publicar = () => {
		try {
			puente?.setMedia?.(
				meta.title, meta.artist, meta.durationMs, !audio.paused,
				posicionMs() ?? 0,
				pistaActual ? `${location.origin}/api/cover/track/${encodeURIComponent(pistaActual)}` : ""
			);
		} catch {
			// sin puente: solo la MediaSession web
		}
	};
	audio.addEventListener("play", () => { emitirPosicion(); publicar(); });
	audio.addEventListener("pause", () => { emitirPosicion(); informarPosicion(true); publicar(); });
	audio.addEventListener("seeked", () => { emitirPosicion(); informarPosicion(true); publicar(); });
	// Duración/posición ya válidas (incluido el arranque con una canción a
	// medias): la notificación del sistema no debe quedarse en 0:00.
	audio.addEventListener("loadedmetadata", () => { emitirPosicion(); publicar(); });
	// Los botones del sistema (MediaSession nativa) entran por aquí.
	window.__localifyNative = {
		cmd(nombre, arg) {
			switch (nombre) {
				case "play": void player.resume(); break;
				case "pause": void player.pause(); break;
				case "next": void player.next(); break;
				case "previous": void player.previous(); break;
				case "seek": void player.seek(arg); break;
				default: break;
			}
		}
	};

	// ── MediaSession web ──
	// `pista`: la fila de pista del estado (snapshot) si ya se tiene; evita /api/track-meta.
	const ponerMetadata = async (trackId, pista) => {
		try {
			const info = pista?.id === trackId && pista.title !== undefined
				? { title: pista.title, artist: pista.artistDisplay, album: pista.albumTitle, durationMs: pista.durationMs }
				: await fetch(`/api/track-meta/${encodeURIComponent(trackId)}`).then((r) => (r.ok ? r.json() : null));
			if ("mediaSession" in navigator) navigator.mediaSession.metadata = new MediaMetadata({
				title: info?.title || "Localify",
				artist: info?.artist || "",
				album: info?.album || ""
			});
			meta = { title: info?.title || "", artist: info?.artist || "", durationMs: info?.durationMs || 0 };
			publicar();
		} catch {
			// sin metadatos la sesión sigue funcionando
		}
	};

	if ("mediaSession" in navigator) {
		navigator.mediaSession.setActionHandler("play", () => void audio.play().catch(() => {}));
		navigator.mediaSession.setActionHandler("pause", () => audio.pause());
		navigator.mediaSession.setActionHandler("nexttrack", () => void player.next());
		navigator.mediaSession.setActionHandler("previoustrack", () => void player.previous());
		navigator.mediaSession.setActionHandler("seekto", (d) => {
			if (d.seekTime != null && audio.duration > 0) {
				audio.currentTime = Math.min(d.seekTime, audio.duration - 1);
			}
		});
		navigator.mediaSession.setActionHandler("seekbackward", () => {
			audio.currentTime = Math.max(0, audio.currentTime - 10);
		});
		navigator.mediaSession.setActionHandler("seekforward", () => {
			if (audio.duration > 0) audio.currentTime = Math.min(audio.currentTime + 10, audio.duration - 1);
		});
	}

	// ── Servicio en primer plano: proceso vivo mientras suena ──
	// Con la reproducción sincronizada activa también se arranca al abrir la app: si no, el móvil
	// en segundo plano sin sonar se quedaba sin red y no seguía al otro equipo.
	const sostenerProceso = (sonando) => {
		try {
			if (sonando) puente?.startPlayback?.();
			else puente?.stopPlayback?.();
		} catch {
			// sin puente (emulador raro, WebView viejo): la limitación de
			// segundo plano de siempre
		}
	};

	void server.status().then((s) => { if (s.paired) sostenerProceso(true); }).catch(() => {});
	alRecibir((ev) => {
		switch (ev.type) {
			case "trackChanged": {
				if (!ev.trackId) break;
				pistaActual = ev.trackId;
				void ponerMetadata(ev.trackId, ev.estado?.track);
				void cargarPista(ev.trackId).then(() => { if (debeSonar()) void audio.play().catch(() => {}); });
				break;
			}
			case "playbackDeviceChanged": {
				remoto = ev.device?.here === false;
				if (remoto) audio.pause();
				else if (quererSonar) void audio.play().catch(() => {});
				break;
			}
			case "playStatusChanged": {
				quererSonar = ev.status === "playing";
				if (debeSonar()) {
					void audio.play().catch(() => {});
					sostenerProceso(true);
					if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
				} else {
					audio.pause();
					sostenerProceso(false);
					if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
				}
				break;
			}
			case "downloadCompleted": {
				// la pista sonando llegó después de fijar el src (404 → el <audio> queda muerto): se
				// recarga; la posición la corrige la sincronización (deriva) si está activa
				if (ev.trackId !== pistaActual) break;
				void cargarPista(pistaActual).then(() => { if (debeSonar()) void audio.play().catch(() => {}); });
				break;
			}
			case "remoteSeek": {
				// otro equipo movió la reproducción: si el <audio> aún no tiene la pista cargada,
				// el salto espera a los metadatos
				const s = Math.max(0, ev.positionMs / 1000);
				if (audio.readyState >= 1) audio.currentTime = s;
				else audio.addEventListener("loadedmetadata", () => { audio.currentTime = s; }, { once: true });
				break;
			}
			case "volumeChanged": {
				audio.volume = Math.min(1, Math.max(0, ev.volume ?? 1));
				break;
			}
			default:
				break;
		}
	});

	// Al abrir la app con una canción ya cargada no llega ningún `trackChanged`:
	// sin esto el <audio> no tendría `src` (el primer play sería mudo) ni
	// habría metadatos para el sistema.
	void player.getState().then((estado) => {
		const id = estado?.track?.id;
		if (!id || pistaActual) return;
		pistaActual = id;
		void cargarPista(id);
		const ms = estado.positionMs ?? 0;
		if (ms > 0) audio.addEventListener("loadedmetadata", () => { audio.currentTime = ms / 1000; }, { once: true });
		void ponerMetadata(id, estado.track);
		// (una app recién abierta no empieza a sonar sola: el backend pasa a pausa lo que quedó
		// "sonando" al arrancar, ver events.lux)
	}).catch(() => {});

	// ── fin de pista y posición → backend ──
	audio.addEventListener("ended", () => informar({ type: "ended" }));

	// Al backend solo le hace falta una posición cada pocos segundos (sesión
	// y sincronización entre equipos); el resto de la UI la mueve el
	// `positionTick` local de abajo, sin viaje de ida y vuelta.
	window.setInterval(() => {
		if (!audio.paused && !audio.ended && audio.duration > 0) informarPosicion();
	}, 3000);

	// La barra de progreso y la letra ya no dependen de que el backend empuje
	// una foto 5 veces por segundo: en el móvil la posición es local.
	// Oculta no hay nada que repintar: se omite y se emite una vez al volver.
	window.setInterval(() => {
		if (!document.hidden && !audio.paused && !audio.ended) emitirPosicion();
	}, 250);
	document.addEventListener("visibilitychange", () => { if (!document.hidden) emitirPosicion(); });

	// Seek fino: client.js avisa aquí antes de mandar el comando al backend,
	// para que el `<audio>` (la única realidad sonora en el móvil) salte a la
	// misma posición.
	window.__localifyWebAudio = {
		seek(ms) {
			if (audio.duration > 0) {
				audio.currentTime = Math.min(Math.max(ms / 1000, 0), audio.duration - 0.5);
			}
		},
		pista: () => pistaActual,
		posicionMs
	};
}
