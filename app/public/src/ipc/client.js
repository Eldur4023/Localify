/**
* Error de la API con su forma tipada.
*
* Se distingue de un fallo del transporte: un `ApiError` es una respuesta
* legítima del backend que la interfaz sabe traducir, mientras que un fallo de
* transporte significa que algo está roto de verdad.
*/
export class LocalifyError extends Error {
	api;
	constructor(api) {
		super(`${api.code}: ${api.messageKey}`);
		this.api = api;
		this.name = "LocalifyError";
	}
	/** `true` si el usuario puede resolverlo desde Ajustes. */
	get actionable() {
		return this.api.actionable;
	}
	/** `true` si reintentar la misma operación puede funcionar. */
	get retryable() {
		return this.api.retryable;
	}
}
/**
 * El transporte del puente es la ÚNICA diferencia con el frontend original:
 * en Localify era `window.__TAURI__.core.invoke`; aquí es HTTP loopback
 * (`/api/invoke`), que es el equivalente natural en Lux. La posición del
 * reproductor y los diálogos nativos viven en el transporte, porque en este
 * port el elemento <audio> (y la ventana GTK) están del lado del WebView.
 */
import { invocar } from "./transport.js";
async function invoke(cmd, args) {
	try {
		return await invocar(cmd, args ?? {});
	} catch (e) {
		// El backend devuelve siempre un `ApiError`; cualquier otra cosa es un
		// fallo del transporte y se propaga tal cual.
		if (typeof e === "object" && e !== null && "code" in e && "messageKey" in e) {
			throw new LocalifyError(e);
		}
		throw e;
	}
}
const pagina = {
	offset: 0,
	limit: null,
	cursor: null
};
/** Construye una petición de paginación con los valores por defecto. */
export function page(patch = {}) {
	return {
		...pagina,
		...patch
	};
}
// ─────────────────────────────────────────────────────────────────────────────
// API
// ─────────────────────────────────────────────────────────────────────────────
export const player = {
	playTrack: (trackId, context) => invoke("player_play_track", {
		trackId,
		context
	}),
	toggle: () => invoke("player_toggle"),
	pause: () => invoke("player_pause"),
	resume: () => invoke("player_resume"),
	next: () => invoke("player_next"),
	previous: () => invoke("player_previous"),
	seek: (positionMs) => {
		// shim móvil: el <audio> del WebView salta a la misma posición
		window.__localifyWebAudio?.seek?.(positionMs);
		return invoke("player_seek", { positionMs });
	},
	setVolume: (volume) => invoke("player_set_volume", { volume }),
	setRepeat: (mode) => invoke("player_set_repeat", { mode }),
	/** Parar sola: `mode` "track" (al acabar la canción), "minutes" u "off". */
	setSleep: (mode, minutes = 0) => invoke("sleep_set", { mode, minutes }),
	setShuffle: (enabled) => invoke("player_set_shuffle", { enabled }),
	/** Estado completo. Es el comando de resincronización tras perder eventos. */
	getState: () => invoke("player_get_state"),
	/** Se sondea a 4 Hz; la posición no viaja como evento. */
	position: () => invoke("player_position")
};
export const queue = {
	get: () => invoke("queue_get"),
	addNext: (trackIds) => invoke("queue_add_next", { trackIds }),
	addLast: (trackIds) => invoke("queue_add_last", { trackIds }),
	remove: (entryId) => invoke("queue_remove", { entryId }),
	move: (entryId, toIndex) => invoke("queue_move", {
		entryId,
		toIndex
	}),
	clearUser: () => invoke("queue_clear_user"),
	jumpTo: (entryId) => invoke("queue_jump_to", { entryId })
};
export const library = {
	/** Funde cada grupo en una sola pista; no se pierde nada (listas, favoritos, historial). */
	mergeDuplicates: () => invoke("library_merge_duplicates"),
	tracks: (filter, sort, req = page()) => invoke("library_tracks", {
		filter,
		sort,
		page: req
	}),
	favorites: (req = page()) => invoke("library_favorites", { page: req }),
	setFavorite: (trackId, enabled) => invoke("library_set_favorite", {
		trackId,
		enabled
	}),
	stats: () => invoke("library_stats"),
	rescan: () => invoke("library_rescan"),
	/**
	* Borra el audio descargado de una pista.
	*
	* La pista no desaparece: sigue en sus playlists y en favoritos, y se vuelve
	* a bajar al reproducirla (salvo las propias). Devuelve `{ trashId }`: "" si no se pudo.
	*/
	deleteDownload: (trackId) => invoke("library_delete_download", { trackId }),
	/** Borra todo el audio descargado. Devuelve cuántas pistas. */
	wipeDownloads: () => invoke("library_wipe_downloads"),
	/**
	* Vuelve a encolar lo que falló al descargarse. Devuelve cuántas.
	*
	* Es la única salida de un fallo de emparejamiento: sin esto, una canción que
	* no se pudo bajar se quedaba así para siempre.
	*/
	retryFailed: () => invoke("library_retry_failed"),
	/** Vuelve a descargar una sola pista cuya descarga falló. */
	retryTrack: (trackId) => invoke("library_retry_track", { trackId }),
	albumDetail: (albumId) => invoke("album_detail", { albumId }),
	artistDetail: (artistId) => invoke("artist_detail", { artistId }),
	/** Abre el selector nativo de audio. Vacío si el usuario cancela. */
	pickImportFiles: () => invoke("library_pick_import_files"),
	/** Importa los ficheros elegidos, para que convivan con lo descargado. */
	importFiles: (paths) => invoke("library_import_files", { paths }),
	/** Sube un fichero de audio (del selector del navegador) y lo importa. */
	uploadImport: async (archivo) => {
		const f = new FormData();
		f.append("audio", archivo, archivo.name);
		// Sin ffprobe (Android) el servidor no sabe la duración: la mide el navegador.
		const durMs = await new Promise((ok) => {
			const a = new Audio();
			const url = URL.createObjectURL(archivo);
			const fin = (v) => { URL.revokeObjectURL(url); ok(Number.isFinite(v) ? Math.round(v * 1000) : 0); };
			a.onloadedmetadata = () => fin(a.duration);
			a.onerror = () => fin(0);
			a.preload = "metadata";
			a.src = url;
		});
		const r = await fetch(`/api/import/upload?durMs=${durMs}`, {
			method: "POST",
			body: f
		});
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return r.json();
	},
	/** Sube la portada propia de una pista (JPEG ya recortado). */
	uploadTrackCover: async (trackId, blob) => {
		const f = new FormData();
		f.append("imagen", blob, "cover.jpg");
		const r = await fetch(`/api/cover/track/${encodeURIComponent(trackId)}`, {
			method: "POST",
			body: f
		});
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
	},
	/** Metadatos editables de una pista. */
	trackMeta: (trackId) => invoke("library_track_meta", { trackId }),
	/** Guarda metadatos y portada; sube la pista al servidor si procede. */
	updateTrack: (trackId, meta) => invoke("library_update_track", {
		trackId,
		...meta
	}),
	/**
	* Borra la pista del catálogo entero: playlists, favoritos e historial se
	* van con ella. Devuelve `{ trashId }`, con el que se puede restaurar entera.
	*/
	deleteTrack: (trackId) => invoke("library_delete_track", { trackId }),
	/** Vuelve una pista a "sin identificar". El audio no se toca. */
	resetMetadata: (trackId) => invoke("library_reset_metadata", { trackId }),
	/** Candidatos del proveedor activo para reasignar metadatos a mano. */
	searchCandidates: (query, limit) => invoke("library_search_candidates", {
		query,
		limit
	}),
	/** Reasigna los metadatos de una pista al candidato elegido. */
	assignMetadata: (trackId, candidate) => invoke("library_assign_metadata", {
		trackId,
		candidate
	})
};
export const downloads = {
	/** En marcha y fallidas: `{ trackId, title, artist, state, bytesDone, bytesTotal, lastError }`. */
	list: () => invoke("downloads_list"),
	cancel: (trackId) => invoke("downloads_cancel", { trackId }),
	/** Baja ese vídeo de YouTube para la canción, sin buscarle pareja. */
	chooseVideo: (trackId, videoId, durationMs) => invoke("downloads_choose_video", { trackId, videoId, durationMs })
};
/** Lo borrado se puede recuperar durante 7 días. */
export const trash = {
	list: () => invoke("trash_list"),
	restore: (id) => invoke("trash_restore", { id }),
	empty: () => invoke("trash_empty")
};
export const search = {
	/**
	* Busca. Devuelve lo local de inmediato; lo remoto llega por el evento
	* `searchRemoteReady` con el mismo `queryId`. `noRemote` repite una consulta
	* sin volver a preguntar al catálogo (ya contestó).
	*/
	query: (q, scope = "all", req = page(), { noRemote = false } = {}) => invoke("search_query", {
		q,
		scope,
		page: req,
		noRemote
	}),
	/**
	 * Resultados de YouTube normal (no YT Music), ya puntuados y filtrados
	 * por el backend. Se pintan en su propia sección, sin persistir nada:
	 * añadir es un gesto explícito (addWeb).
	 */
	web: (query, limit = 8) => invoke("library_search_web", {
		query,
		limit
	}),
	/** Crea la pista a partir de un resultado de YouTube y encola la descarga. */
	addWeb: (candidato) => invoke("library_add_web_track", {
		videoId: candidato.id,
		title: candidato.title,
		artistDisplay: candidato.artistDisplay,
		durationMs: candidato.durationMs
	})
};
export const playlists = {
	list: () => invoke("playlist_list"),
	create: (name) => invoke("playlist_create", { name }),
	rename: (playlistId, name) => invoke("playlist_rename", {
		playlistId,
		name
	}),
	remove: (playlistId) => invoke("playlist_delete", { playlistId }),
	/** `sort`: "" (el de la playlist), "title", "artist", "album" o "duration"; con "-" delante, al revés. */
	detail: (playlistId, req = page(), sort = "") => invoke("playlist_detail", {
		playlistId,
		page: req,
		sort
	}),
	/** Nombres de las canciones a un .txt (diálogo nativo); en el móvil devuelve `text`. */
	exportNames: (playlistId, sort = "") => invoke("playlist_export", { playlistId, sort }),
	addTracks: (playlistId, trackIds, atIndex = null) => invoke("playlist_add_tracks", {
		playlistId,
		trackIds,
		atIndex
	}),
	removeEntries: (playlistId, entryIds) => invoke("playlist_remove_entries", {
		playlistId,
		entryIds
	}),
	/** Un solo `UPDATE` en el backend: se puede aplicar de forma optimista. */
	reorder: (playlistId, entryId, toIndex) => invoke("playlist_reorder", {
		playlistId,
		entryId,
		toIndex
	}),
	/** Reordena la playlist entre sus hermanas, en la barra lateral. */
	reorderList: (playlistId, toIndex) => invoke("playlist_reorder_list", {
		playlistId,
		toIndex
	}),
	setDescription: (playlistId, description) => invoke("playlist_set_description", {
		playlistId,
		description
	}),
	/**
	* Importa una lista pública. El destino lo decide la URL, no el catálogo
	* activo: sirve tanto para Spotify como para YouTube Music.
	*/
	import: (urlOrId) => invoke("playlist_import", { urlOrId }),
	/** Encola la descarga de todas las pistas que falten. */
	download: (playlistId) => invoke("playlist_download", { playlistId }),
	/** Sube la foto propia de la playlist (JPEG ya recortado). */
	uploadCover: async (playlistId, blob) => {
		const f = new FormData();
		f.append("imagen", blob, "cover.jpg");
		const r = await fetch(`/api/cover/playlist/${encodeURIComponent(playlistId)}`, {
			method: "POST",
			body: f
		});
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
	},
	clearCover: (playlistId) => invoke("playlist_clear_cover", { playlistId })
};
export const home = { sections: () => invoke("home_sections") };
export const lyrics = { 
/** `null` significa que no hay letra. No es un error. */
get: (trackId) => invoke("lyrics_get", { trackId }) };
export const settings = {
	get: () => invoke("settings_get"),
	patch: (patch) => invoke("settings_patch", { patch }),
	audioDevices: () => invoke("settings_audio_devices"),
	eqProfiles: () => invoke("settings_eq_profiles"),
	/**
	* Abre en el navegador una página de configuración conocida.
	*
	* El destino es un nombre de una lista cerrada, no una URL: la pone el
	* backend. Así el frontend no puede mandar cualquier cosa al manejador de
	* protocolos del sistema.
	*/
	openExternal: (destino) => invoke("settings_open_external", { destino }),
	/**
	* Aplica un ecualizador **sin guardarlo**.
	*
	* Es lo que se llama en cada movimiento de un deslizador: el motor cambia
	* coeficientes sin cortar el sonido, y guardar a ese ritmo serían decenas de
	* transacciones por segundo.
	*/
	previewEq: (profile) => invoke("settings_preview_eq", { profile }),
	/** Abre el selector nativo. `null` si el usuario cancela. */
	pickFolder: () => invoke("settings_pick_folder"),
	/** Selector nativo para el fichero de cookies en formato Netscape. */
	pickCookies: () => invoke("settings_pick_cookies"),
	/**
	* Comprueba que las cookies configuradas sirven de verdad.
	*
	* Elegir un navegador en un desplegable no garantiza nada: yt-dlp puede no
	* saber descifrar su almacén. Sin esta comprobación uno se entera tres
	* canciones después, cuando el fallo ya no se parece a lo que tocó.
	*/
	testCookies: () => invoke("settings_test_cookies"),
	/** Fuerza la comprobación de versión de yt-dlp, que ya se hace al arrancar (ytdlp_comprobar_arranque). */
	updateYtdlp: () => invoke("settings_update_ytdlp"),
	/**
	* Cambia la carpeta de la biblioteca.
	*
	* Devuelve al instante el identificador de la operación: con `moveExisting`,
	* copiar la biblioteca puede tardar minutos. El avance llega por
	* `libraryMoveProgress` y el final por `libraryPathChanged`.
	*/
	changeLibraryPath: (path, moveExisting) => invoke("settings_change_library_path", {
		path,
		moveExisting
	})
};
export const stats = { 
/** Tiempo total escuchado y las canciones y artistas que más se llevan. */
get: () => invoke("stats_get") };

/**
* Servidor personal opcional (Serverify). Todo es opcional: sin servidor o sin
* vincular el backend responde con un error tipado y la app sigue siendo local.
*/
/** Avisos de versión nueva (releases de GitHub). */
export const actualizaciones = {
	status: () => invoke("update_status"),
	check: () => invoke("update_check"),
	install: () => invoke("update_install")
};
export const server = {
	status: () => invoke("server_status"),
	/** Vincula este equipo: dirección, puerto y el código del servidor (sale en su log al arrancar). */
	connect: (host, port, code) => invoke("server_connect", { host, port, code }),
	/** Desvincula este equipo (y lo quita de la lista del servidor). */
	disconnect: () => invoke("server_disconnect"),
	setUpload: (enabled) => invoke("server_set_upload", { enabled }),
	setStream: (enabled) => invoke("server_set_stream", { enabled }),
	renameDevice: (name) => invoke("server_rename_device", { name }),
	/** Mis equipos: `{ deviceId (este), devices: [{ deviceId, name, platform, online, active, agoS }] }`. */
	devices: () => invoke("server_devices"),
	removeDevice: (deviceId) => invoke("server_device_remove", { deviceId }),
	/** Que la reproducción pase a sonar en ese equipo. */
	transfer: (deviceId) => invoke("server_transfer", { deviceId }),
	me: () => invoke("server_me"),
	updateMe: (displayName, bio) => invoke("server_update_me", { displayName, bio }),
	/** Descarga de la nube: trae biblioteca, favoritos y playlists que no tengo; nunca baja lo que ya tengo. */
	pull: () => invoke("server_pull"),
	/** Sube un lote de la biblioteca descargada; repetir con `next` hasta `done`. */
	syncLibrary: (offset) => invoke("server_sync_library", { offset })
};
