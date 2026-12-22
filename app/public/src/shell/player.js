/**
* Barra de reproducción.
*
* Vive fuera del router y no se desmonta nunca: navegar no puede cortar la
* música ni parpadear los controles.
*
* ## La posición sale del motor de audio, y solo de ahí
*
* Llega como `positionTick`, en cada foto que el backend empuja mientras suena
* (unas 5 por segundo). Es la posición del motor de audio nativo, lo que se
* oye; los estados que devuelve el backend traen esa misma, así que pintar()
* tampoco la contradice.
*
* ## Arrastrar la barra no salta hasta soltar
*
* Mientras se arrastra, la barra deja de seguir a la reproducción: si no, cada
* foto tiraría del pulgar de vuelta y sería imposible apuntar.
*/
import { player } from "../ipc/client.js";
import { mountSelectorDispositivo } from "../ui/dispositivos.js";
import { alRecibir } from "../ipc/events.js";
import { alCambiarIdioma, t } from "../i18n/index.js";
import { botonIcono, cambiarIcono, icono } from "../ui/icons.js";
import { ponerPortadaDePista } from "../ui/cards.js";
import { colorDePortada } from "../ui/color.js";
import { abrirMenu } from "../ui/menu.js";
import { opcionesDePista } from "../ui/opciones-pista.js";
import { nodo } from "../ui/dom.js";
/** Formatea una duración como `m:ss`. */
export function duracion(ms) {
	const total = Math.max(0, Math.floor(ms / 1e3));
	const m = Math.floor(total / 60);
	const s = total % 60;
	return `${m}:${String(s).padStart(2, "0")}`;
}
export function mountPlayerBar(contenedor, opciones) {
	contenedor.replaceChildren();
	// ── Izquierda: qué suena ────────────────────────────────────────────────
	const info = nodo("div", "pb__info");
	const portada = nodo("div", "pb__cover");
	portada.append(icono("music", 22));
	const textos = nodo("div", "pb__texts");
	const titulo = nodo("div", "pb__title");
	const artista = nodo("div", "pb__artist");
	const dispositivo = mountSelectorDispositivo();
	textos.append(titulo, artista, dispositivo.aviso);
	const megusta = botonIcono("heart", "", () => {}, { tamano: 18 });
	info.append(portada, textos, megusta);
	// En móvil el mini-reproductor es un botón: tocarlo abre la vista de la canción.
	info.addEventListener("click", (e) => {
		if (matchMedia("(max-width: 700px)").matches && !e.target.closest("button")) opciones.alAmpliar();
	});
	/**
	* La canción que suena acepta clic derecho, como cualquier otra fila.
	*
	* Es la que más a mano está de toda la aplicación —lleva ahí desde que
	* empezó a sonar— y era la única sin menú: para meterla en una playlist había
	* que ir a buscarla a otra pantalla.
	*
	* El contexto es `single`: lo que suena ya viene de algún sitio, y
	* reproducirla desde aquí no debería cambiar lo que va después.
	*/
	const alMenuDeLaActual = (e) => {
		const pista = estado?.track;
		if (!pista) return;
		e.preventDefault();
		abrirMenu(e.clientX, e.clientY, opcionesDePista(pista, {
			contexto: () => ({ kind: "single" }),
			alCambiar: refrescar
		}));
	};
	info.addEventListener("contextmenu", alMenuDeLaActual);
	// ── Centro: controles y progreso ────────────────────────────────────────
	const centro = nodo("div", "pb__center");
	const controles = nodo("div", "pb__controls");
	const aleatorio = botonIcono("shuffle", "", () => void alternarAleatorio(), { tamano: 18 });
	const anterior = botonIcono("previous", "", () => void player.previous().then(pintar), { tamano: 20 });
	const tocar = botonIcono("play", "", () => void player.toggle().then(pintar), {
		tamano: 20,
		clase: "pb__play"
	});
	const siguiente = botonIcono("next", "", () => void player.next().then(pintar), { tamano: 20 });
	const repetir = botonIcono("repeat", "", () => void rotarRepeticion(), { tamano: 18 });
	controles.append(aleatorio, anterior, tocar, siguiente, repetir);
	const barra = nodo("div", "pb__progress");
	const transcurrido = nodo("span", "pb__time");
	const total = nodo("span", "pb__time");
	const rango = document.createElement("input");
	rango.type = "range";
	rango.min = "0";
	rango.max = "1000";
	rango.value = "0";
	rango.className = "pb__seek";
	barra.append(transcurrido, rango, total);
	centro.append(controles, barra);
	// ── Derecha: cola, letra, volumen ───────────────────────────────────────
	const derecha = nodo("div", "pb__right");
	const cola = botonIcono("queue", "", opciones.alAbrirCola, { tamano: 18 });
	const dormir = botonIcono("clock", "", () => menuDormir(), { tamano: 18 });
	const ampliar = botonIcono("expand", "", opciones.alAmpliar, { tamano: 18 });
	const silencio = botonIcono("volume", "", () => void alternarSilencio(), { tamano: 18 });
	const volumen = document.createElement("input");
	volumen.type = "range";
	volumen.min = "0";
	volumen.max = "100";
	volumen.value = "100";
	volumen.className = "pb__volume";
	derecha.append(dispositivo.boton, dormir, cola, ampliar, silencio, volumen);
	contenedor.append(info, centro, derecha);
	// ── Estado local ────────────────────────────────────────────────────────
	let estado = null;
	let arrastrando = false;
	let volumenPrevio = 1;
	/**
	* Pista cuya portada está puesta ahora mismo.
	*
	* Antes se guardaba el **álbum**, y las canciones sin álbum —lo importado de
	* una lista pública llega así— compartían todas la misma clave `null`: la
	* comparación las daba por iguales y el reproductor se quedaba sin carátula
	* para siempre.
	*/
	let pistaPintada = null;
	function etiquetas() {
		aleatorio.setAttribute("aria-label", t("player.shuffle"));
		aleatorio.title = t("player.shuffle");
		anterior.setAttribute("aria-label", t("player.previous"));
		anterior.title = t("player.previous");
		siguiente.setAttribute("aria-label", t("player.next"));
		siguiente.title = t("player.next");
		cola.setAttribute("aria-label", t("player.queue"));
		cola.title = t("player.queue");
		ampliar.setAttribute("aria-label", t("player.expand"));
		ampliar.title = t("player.expand");
		pintarDormir();
		volumen.setAttribute("aria-label", t("player.volume"));
		rango.setAttribute("aria-label", t("player.play"));
		pintarBoton();
		pintarRepeticion();
		if (!estado?.track) titulo.textContent = t("player.nothing");
	}
	let iconoBoton = null;
	let iconoRepetir = null;
	function pintarBoton() {
		const sonando = estado?.status === "playing";
		const ic = sonando ? "pause" : "play";
		if (ic !== iconoBoton) cambiarIcono(tocar, ic, 20);
		iconoBoton = ic;
		const etiqueta = sonando ? t("player.pause") : t("player.play");
		tocar.setAttribute("aria-label", etiqueta);
		tocar.title = etiqueta;
	}
	function pintarRepeticion() {
		const modo = estado?.repeat ?? "off";
		const ic = modo === "track" ? "repeat-one" : "repeat";
		if (ic !== iconoRepetir) cambiarIcono(repetir, ic, 18);
		iconoRepetir = ic;
		repetir.classList.toggle("is-active", modo !== "off");
		const etiqueta = modo === "off" ? t("player.repeat_off") : modo === "queue" ? t("player.repeat_queue") : t("player.repeat_track");
		repetir.setAttribute("aria-label", etiqueta);
		repetir.title = etiqueta;
	}
	let iconoMegusta = null;
	function pintar(nuevo) {
		// Las respuestas llegan en cualquier orden (16 hebras en el servidor):
		// una más vieja que lo pintado dejaba el botón al revés de lo que suena,
		// y nada lo corregía hasta el siguiente cambio de estado.
		if (estado && nuevo.revision < estado.revision) return;
		estado = nuevo;
		titulo.textContent = nuevo.track?.title ?? t("player.nothing");
		artista.textContent = nuevo.track?.artistDisplay ?? "";
		const icMg = nuevo.track?.isFavorite ? "heart-filled" : "heart";
		if (icMg !== iconoMegusta) cambiarIcono(megusta, icMg, 18);
		iconoMegusta = icMg;
		megusta.classList.toggle("is-active", nuevo.track?.isFavorite === true);
		// La portada se rehace en cada cambio de pista: reutilizar la etiqueta
		// dejaría un instante la carátula de la canción anterior sobre el título
		// de la nueva.
		if (nuevo.track?.id !== pistaPintada) {
			pistaPintada = nuevo.track?.id ?? null;
			portada.querySelector(".portada")?.remove();
			if (nuevo.track) {
				ponerPortadaDePista(portada, nuevo.track.id);
				// el reproductor y la vista de la canción se tiñen con la portada
				const img = portada.querySelector(".portada");
				const teñir = () => {
					const c = colorDePortada(img);
					if (c) document.documentElement.style.setProperty("--np-color", c);
				};
				if (img?.complete && img.naturalWidth) teñir();
				else img?.addEventListener("load", teñir, { once: true });
			} else {
				document.documentElement.style.removeProperty("--np-color");
			}
		}
		total.textContent = duracion(nuevo.durationMs);
		aleatorio.classList.toggle("is-active", nuevo.shuffle);
		pintarDormir();
		volumen.value = String(Math.round(nuevo.volume * 100));
		pintarVolumen();
		pintarBoton();
		pintarRepeticion();
		pintarPosicion(nuevo.positionMs, nuevo.durationMs);
	}
	function pintarPosicion(pos, dur) {
		transcurrido.textContent = duracion(pos);
		if (arrastrando) return;
		const fraccion = dur > 0 ? pos / dur : 0;
		rango.value = String(Math.round(fraccion * 1e3));
		// La variable alimenta el degradado de la barra: sin ella habría que
		// pintar dos elementos superpuestos.
		rango.style.setProperty("--avance", `${fraccion * 100}%`);
	}
	/** Colorea la parte llena de la barra de volumen. */
	function pintarVolumen() {
		volumen.style.setProperty("--avance", `${volumen.value}%`);
	}
	/** Temporizador de apagado: "" (sin poner), "track" o el instante en que para. */
	function pintarDormir() {
		const s = estado?.sleep ?? "";
		dormir.classList.toggle("is-active", s !== "");
		const etiqueta = s === "" ? t("sleep.title") : s === "track" ? t("sleep.on_track")
			: t("sleep.on_minutes", { time: new Date(Number(s)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
		dormir.setAttribute("aria-label", etiqueta);
		dormir.title = etiqueta;
	}
	function menuDormir() {
		const poner = (modo, min) => () => void player.setSleep(modo, min).then(pintar);
		const caja = dormir.getBoundingClientRect();
		const opciones = [15, 30, 45, 60, 90].map((m) => ({ clave: `m${m}`, etiqueta: t("sleep.minutes", { count: m }), ejecutar: poner("minutes", m) }));
		opciones.push({ clave: "track", separar: true, etiqueta: t("sleep.end_of_track"), ejecutar: poner("track") });
		if (estado?.sleep) opciones.push({ clave: "off", separar: true, etiqueta: t("sleep.off"), icono: "close", ejecutar: poner("off") });
		abrirMenu(caja.left, caja.top, opciones);
	}
	async function alternarAleatorio() {
		pintar(await player.setShuffle(!(estado?.shuffle ?? false)));
	}
	async function rotarRepeticion() {
		const actual = estado?.repeat ?? "off";
		const siguiente = actual === "off" ? "queue" : actual === "queue" ? "track" : "off";
		pintar(await player.setRepeat(siguiente));
	}
	async function alternarSilencio() {
		const actual = estado?.volume ?? 1;
		if (actual > 0) {
			volumenPrevio = actual;
			pintar(await player.setVolume(0));
			cambiarIcono(silencio, "volume-mute", 18);
		} else {
			pintar(await player.setVolume(volumenPrevio));
			cambiarIcono(silencio, "volume", 18);
		}
	}
	// ── Interacción ─────────────────────────────────────────────────────────
	rango.addEventListener("pointerdown", () => {
		arrastrando = true;
	});
	// Teclado (Tab + flechas/Home/End): no hay pointerdown, así que sin esto
	// "change" llega con arrastrando aún en false y alSoltarBarra no hace nada.
	// Solo las teclas que mueven el control: cualquier otra (Alt, Super para
	// minimizar, espacio...) no dispara "change" y dejaba la barra congelada.
	const TECLAS_BARRA = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
	rango.addEventListener("keydown", (e) => {
		if (TECLAS_BARRA.has(e.key)) arrastrando = true;
	});
	rango.addEventListener("input", () => {
		// Mientras se arrastra se muestra el destino, aunque el audio siga donde
		// estaba: sin esta respuesta inmediata, arrastrar parece que no hace nada.
		const dur = estado?.durationMs ?? 0;
		const destino = Number(rango.value) / 1e3 * dur;
		transcurrido.textContent = duracion(destino);
		rango.style.setProperty("--avance", `${Number(rango.value) / 10}%`);
	});
	const alSoltarBarra = () => {
		if (!arrastrando) return;
		arrastrando = false;
		const dur = estado?.durationMs ?? 0;
		void player.seek(Math.round(Number(rango.value) / 1e3 * dur)).then(pintar);
	};
	rango.addEventListener("pointerup", alSoltarBarra);
	rango.addEventListener("change", alSoltarBarra);
	volumen.addEventListener("input", () => {
		// El relleno se pinta aquí y no al llegar la respuesta: esperar al backend
		// dejaría la barra un instante por detrás del pulgar en cada movimiento.
		pintarVolumen();
		void player.setVolume(Number(volumen.value) / 100);
	});
	megusta.addEventListener("click", () => {
		const pista = estado?.track;
		if (!pista) return;
		void import("../ipc/client.js").then(({ library }) => library.setFavorite(pista.id, !pista.isFavorite).then(refrescar));
	});
	// ── Sincronización ──────────────────────────────────────────────────────
	function refrescar() {
		void player.getState().then(pintar).catch(() => {});
	}
	const dejarEventos = alRecibir((evento) => {
		// La foto SSE ya trae el estado completo: sin viaje extra. Varios eventos de
		// la misma foto comparten objeto, se pinta una vez.
		const sincronizar = () => {
			if (!evento.estado) refrescar();
			else if (evento.estado !== estado) pintar(evento.estado);
		};
		switch (evento.type) {
			// Cada revision nueva, no solo los cambios de estado que ve una
			// foto: una pausa→suena entre dos fotos no cambia "status".
			case "queueChanged":
			case "trackChanged":
			case "playStatusChanged":
			case "shuffleChanged":
			case "repeatModeChanged":
			case "volumeChanged":
				sincronizar();
				break;
			case "positionTick":
				if (!arrastrando) pintarPosicion(evento.positionMs, evento.durationMs || (estado?.durationMs ?? 0));
				break;
			default: break;
		}
	});
	/**
	* La barra espaciadora pausa y reanuda.
	*
	* ## Escribir manda
	*
	* Es el detalle que hace o rompe este atajo: si se captura sin mirar dónde
	* está el foco, la caja de búsqueda deja de admitir espacios y escribir
	* «bohemian rhapsody» se vuelve imposible mientras el atajo parece funcionar.
	*
	* Tampoco se toca cuando el foco está en un botón o un enlace: el navegador
	* ya los activa con espacio, y hacerlo también aquí alternaría dos veces.
	*/
	const alEspacio = (e) => {
		if (e.code !== "Space" || e.repeat || e.defaultPrevented) return;
		const activo = document.activeElement;
		const escribiendo = activo instanceof HTMLInputElement && activo.type !== "range" || activo instanceof HTMLTextAreaElement || activo instanceof HTMLSelectElement || activo instanceof HTMLElement && activo.isContentEditable;
		const yaLoManeja = activo instanceof HTMLButtonElement || activo instanceof HTMLAnchorElement;
		if (escribiendo || yaLoManeja) return;
		// Sin esto la página se desplazaría, que es lo que hace el espacio por
		// defecto en cualquier documento.
		e.preventDefault();
		void player.toggle().then(pintar);
	};
	globalThis.addEventListener("keydown", alEspacio);
	const dejarIdioma = alCambiarIdioma(etiquetas);
	etiquetas();
	// El relleno inicial, antes de que llegue el primer estado: si no, la barra
	// arranca vacía aunque el pulgar esté al máximo.
	pintarVolumen();
	refrescar();
	return {
		refrescar,
		destroy() {
			globalThis.removeEventListener("keydown", alEspacio);
			dispositivo.destroy();
			dejarEventos();
			dejarIdioma();
			contenedor.replaceChildren();
		}
	};
}
