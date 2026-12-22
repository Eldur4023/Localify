/**
* Lista de pistas: la fila que aparece en media aplicación.
*
* Canciones, Tus me gusta, álbum, artista, playlist y búsqueda muestran lo
* mismo con variaciones pequeñas. Tenerla en un sitio hace que el menú
* contextual, el arrastre y el teclado se comporten igual en todas, que es la
* mitad de la sensación de que una aplicación está bien hecha.
*
* ## La fila sí dice si la canción está descargada
*
* Hubo un tiempo en que no lo decía: un punto de color se quitó junto con una
* llamada por ventana visible al desplazarse, y con las dos se fue toda
* indicación de estado. Pulsar una fila sigue reproduciendo en cualquier
* caso —eso no ha cambiado—, pero dejar al usuario sin saber por qué una
* canción no suena todavía es peor que un punto que no se puede accionar.
*
* El indicador vive por completo de eventos ya existentes
* (`downloadProgress`, `availabilityChanged`): nunca se sondea una fila por su
* cuenta, así que no se repite el error de antes.
*
* ## Las carátulas se reciclan con la fila
*
* Cada fila lleva su miniatura, y la etiqueta `<img>` se reutiliza en lugar de
* recrearse. Es lo que hace viable ponerlas en una lista de cincuenta mil
* canciones: ver [`comienzoReciclable`].
*
* ## Sobre el teclado
*
* Una lista virtualizada no puede tener 50 000 elementos enfocables, así que el
* contenedor es el que recibe el foco y `aria-activedescendant` señala la fila
* activa. Es el patrón que los lectores de pantalla entienden para listas
* largas, y el único compatible con reciclar nodos.
*/
import { library, player } from "../ipc/client.js";
import { alRecibirTipo } from "../ipc/events.js";
import { idioma, t } from "../i18n/index.js";
import { duracion } from "../shell/player.js";
import { comienzoReciclable } from "./cards.js";
import { abrirMenu } from "./menu.js";
import { opcionesDePista } from "./opciones-pista.js";
import { arrastrable, reordenable } from "./dnd.js";
import { icono } from "./icons.js";
import { motivo } from "./motivo.js";
import { mountVirtualList } from "./virtual-list.js";
import { nodo } from "./dom.js";
/** Altura de fila. Debe coincidir con `.track` en el CSS. */
const ALTO_FILA = 56;
/**
* Fecha de una celda: día, mes abreviado y año.
*
* Se construye un formateador por idioma y se guarda. `Intl.DateTimeFormat` es
* caro de crear —compila reglas de localización— y aquí se llamaría una vez por
* fila y por repintado: en una lista larga eso es miles de construcciones por
* scroll.
*/
const FORMATOS = new Map();
function fechaCorta(segundos) {
	if (segundos === null) return "";
	const loc = idioma();
	let formato = FORMATOS.get(loc);
	if (!formato) {
		formato = new Intl.DateTimeFormat(loc, {
			day: "numeric",
			month: "short",
			year: "numeric"
		});
		FORMATOS.set(loc, formato);
	}
	return formato.format(new Date(segundos * 1e3));
}
/**
* Pinta el indicador de estado de descarga de una fila.
*
* Un porcentaje mientras se descarga, la nube cuando ya está en disco, un
* aviso si falló, y nada en el resto de casos: `Absent` no dice nada porque
* pulsar reproduce igual, y decir "no descargada" en cada fila de una
* biblioteca de cincuenta mil canciones sería ruido, no información.
*/
function pintarDisponibilidad(el, a) {
	// Mismo estado que ya está pintado: no se toca el DOM (salvo el % de descarga).
	const clave = a.kind === "failed" ? `failed:${a.reasonKey}` : a.kind === "downloading" || a.kind === "local" || a.kind === "streaming" ? a.kind : "absent";
	if (clave === el._clave && clave !== "downloading") return;
	el._clave = clave;
	switch (a.kind) {
		case "downloading":
			pintarProgreso(el, a.progress);
			break;
		case "local":
			pintarDescargada(el);
			break;
		case "streaming":
			pintarStreaming(el);
			break;
		case "failed":
			pintarFallida(el, a.reasonKey);
			break;
		default: pintarAusente(el);
	}
}
function pintarProgreso(el, percent) {
	el._clave = "downloading";
	el.onclick = null;
	el.className = "track__state track__state--downloading";
	el.textContent = `${Math.round(percent * 100)}%`;
	el.title = "";
}
const svgCache = new Map();
/** Un SVG por (nombre, tamaño) construido una vez; cada fila recibe un clon. */
function iconoClonado(nombre, tam) {
	const k = `${nombre}:${tam}`;
	let svg = svgCache.get(k);
	if (!svg) svgCache.set(k, svg = icono(nombre, tam));
	return svg.cloneNode(true);
}
function pintarDescargada(el) {
	el._clave = "local";
	el.onclick = null;
	el.className = "track__state track__state--local";
	el.replaceChildren(iconoClonado("cloud-download", 16));
	el.title = t("tracks.downloaded");
}
function pintarStreaming(el) {
	el._clave = "streaming";
	el.onclick = null;
	el.className = "track__state track__state--local";
	el.replaceChildren(iconoClonado("cloud", 16));
	el.title = t("tracks.streaming");
}
function pintarFallida(el, reasonKey) {
	el._clave = `failed:${reasonKey}`;
	el.className = "track__state track__state--failed";
	el.replaceChildren(iconoClonado("refresh", 16));
	el.title = `${motivo(reasonKey).texto} — ${t("tracks.redownload")}`;
	// Un clic vuelve a descargarla: la fila pasa a "0 %" y los eventos de descarga la llevan
	// hasta el final (o de vuelta a fallida)
	el.onclick = (e) => {
		e.stopPropagation();
		const id = el.closest("[data-track-id]")?.dataset["trackId"];
		if (!id) return;
		pintarProgreso(el, 0);
		el.onclick = null;
		void library.retryTrack(id).catch(() => pintarFallida(el, reasonKey));
	};
}
function pintarAusente(el) {
	el._clave = "absent";
	el.onclick = null;
	el.className = "track__state";
	el.replaceChildren();
	el.title = "";
}
export function mountTrackList(contenedor, opciones) {
	let activa = -1;
	/**
	* Piezas de cada fila, por fila.
	*
	* Un `WeakMap` y no una búsqueda por índice entre `fila.children`: el orden
	* de los hijos ya cambió una vez —al quitar el punto de disponibilidad— y
	* desmontar la tupla al pintar es la clase de error que no da ningún aviso,
	* solo pone el título donde iba el artista.
	*/
	const piezas = new WeakMap();
	// Caja propia: la cabecera de columnas y la lista virtual son hermanas, y
	// `mountVirtualList` reemplaza los hijos del contenedor que recibe. Sin este
	// envoltorio, montar la lista se llevaría la cabecera por delante.
	const caja = nodo("div", "lista");
	caja.append(cabeceraDeColumnas());
	const cuerpo = nodo("div", "lista__cuerpo");
	caja.append(cuerpo);
	contenedor.replaceChildren(caja);
	const lista = mountVirtualList(cuerpo, {
		rowHeight: ALTO_FILA,
		createRow() {
			const limpiezas = [];
			const fila = nodo("div", "track");
			fila.setAttribute("role", "option");
			// Los hijos se crean una vez; `renderRow` solo cambia su contenido.
			// Crear nodos al pintar anularía el reciclado.
			const trozo = (clase) => {
				const span = nodo("span", `track__${clase}`);
				return span;
			};
			const numero = trozo("index");
			const titulo = trozo("title");
			const artista = trozo("artist");
			const tiempo = trozo("time");
			const estado = trozo("state");
			const comienzo = comienzoReciclable();
			// Título y artista van apilados en una celda, no en dos columnas: es lo
			// que deja sitio para álbum y fecha sin comerse el título, y lo que hace
			// que la fila se lea de un vistazo —qué canción y de quién, juntos—.
			const principal = nodo("span", "track__main");
			principal.append(titulo, artista);
			const album = opciones.conAlbum === true ? trozo("album") : null;
			const fecha = opciones.conFecha === true ? trozo("added") : null;
			fila.append(numero, ...comienzo.nodos, principal);
			if (album) fila.append(album);
			if (fecha) fila.append(fecha);
			fila.append(tiempo, estado);
			piezas.set(fila, {
				numero,
				titulo,
				artista,
				album,
				fecha,
				tiempo,
				estado,
				comienzo
			});
			const mas = document.createElement("button");
			mas.type = "button";
			mas.className = "track__more bicono";
			mas.tabIndex = -1;
			mas.append(icono("more", 16));
			fila.append(mas);
			limpiezas.push(arrastrable(fila, () => [fila.dataset["trackId"] ?? ""]));
			if (opciones.playlistId) {
				limpiezas.push(reordenable(fila, () => fila.dataset["entryId"] ?? ""));
			}
			fila.addEventListener("contextmenu", (e) => {
				e.preventDefault();
				abrir(indiceDe(fila), e.clientX, e.clientY);
			});
			mas.addEventListener("click", (e) => {
				// Sin esto, abrir el menú de una fila también la reproduciría: el
				// clic del botón sube hasta la fila, que ahora sí reproduce.
				e.stopPropagation();
				const caja = mas.getBoundingClientRect();
				abrir(indiceDe(fila), caja.left, caja.bottom);
			});
			// Un clic reproduce. Spotify pide dos, pero aquí una fila no tiene otra
			// acción que competir por el clic simple: seleccionar por seleccionar no
			// sirve para nada, y obligar a dos pulsaciones para lo único que se hace
			// con una canción es cobrar un peaje sin contrapartida.
			fila.addEventListener("click", () => {
				const i = indiceDe(fila);
				marcar(i);
				reproducir(i);
			});
			return { el: fila, limpiar: () => { for (const q of limpiezas.splice(0)) q(); } };
		},
		renderRow(fila, pista, indice) {
			const p = piezas.get(fila);
			if (p) {
				p.numero.textContent = opciones.numerar === false ? "" : String(indice + 1);
				p.titulo.textContent = pista.title;
				p.artista.textContent = pista.artistDisplay;
				p.tiempo.textContent = duracion(pista.durationMs);
				// Se repinta siempre, incluso al reciclar: una fila reutilizada para
				// otra pista no debe arrastrar el estado de descarga de la anterior.
				pintarDisponibilidad(p.estado, pista.availability);
				p.comienzo.pintar(pista.albumId, pista.id);
				if (p.album) p.album.textContent = pista.albumTitle ?? "";
				if (p.fecha) p.fecha.textContent = fechaCorta(pista.addedAt);
			}
			fila.dataset["trackId"] = pista.id;
			fila.dataset["indice"] = String(indice);
			const entry = opciones.entryIdDe?.(pista, indice);
			if (entry) fila.dataset["entryId"] = entry;
			fila.id = `pista-${indice}`;
			fila.classList.toggle("is-active", indice === activa);
			fila.setAttribute("aria-selected", String(indice === activa));
		},
		loadMore: opciones.cargar
	});
	lista.el.tabIndex = 0;
	lista.el.setAttribute("role", "listbox");
	lista.el.setAttribute("aria-label", t("library.tracks"));
	/**
	* Fila de títulos de columna.
	*
	* `aria-hidden`: el `listbox` de abajo ya se anuncia con su propia etiqueta y
	* cada fila con su contenido. Un lector de pantalla que leyera además esta
	* fila diría cinco palabras sueltas que no corresponden a nada accionable.
	*/
	function cabeceraDeColumnas() {
		const fila = nodo("div", "lista__cabecera");
		// Con columnas que ordenan sí hay algo accionable: los botones se anuncian.
		if (!opciones.ordenar) fila.setAttribute("aria-hidden", "true");
		const celda = (clase, texto) => {
			const span = nodo("span", `track__${clase}`, texto);
			return span;
		};
		/** Título de columna; si la vista sabe ordenar, pulsarlo ordena por `campo`. */
		const titulo = (campo, contenido) => {
			if (!opciones.ordenar) return contenido;
			const b = nodo("button", "lista__orden");
			b.type = "button";
			b.append(contenido);
			b.addEventListener("click", () => {
				const orden = opciones.ordenar(campo);
				for (const otro of fila.querySelectorAll(".lista__orden")) {
					otro.classList.remove("is-asc", "is-desc");
					otro.removeAttribute("aria-pressed");
				}
				if (orden) {
					b.classList.add(orden.startsWith("-") ? "is-desc" : "is-asc");
					b.setAttribute("aria-pressed", "true");
				}
			});
			return b;
		};
		const principal = celda("main", "");
		principal.append(titulo("title", t("tracks.col.title")));
		if (opciones.ordenar) principal.append(titulo("artist", t("library.sort.artist")));
		fila.append(
			celda("index", "#"),
			// El hueco de la carátula no se titula, pero tiene que ocupar: sin él,
			// "Título" empezaría cuarenta píxeles a la izquierda de los títulos.
			celda("hueco", ""),
			principal
		);
		if (opciones.conAlbum === true) {
			const album = celda("album", "");
			album.append(titulo("album", t("tracks.col.album")));
			fila.append(album);
		}
		if (opciones.conFecha === true) fila.append(celda("added", t("tracks.col.added")));
		// La duración se titula con un reloj y no con la palabra: "Duración" no cabe
		// en las cinco cifras que ocupa la columna.
		const reloj = celda("time", "");
		reloj.title = t("tracks.col.duration");
		const boton = titulo("duration", icono("clock", 16));
		if (opciones.ordenar) boton.setAttribute("aria-label", t("tracks.col.duration"));
		reloj.append(boton);
		fila.append(reloj);
		// Mismo motivo que el hueco de la carátula: la columna de estado no tiene
		// texto que titular, pero tiene que ocupar su sitio para que "Duración" no
		// se desplace.
		fila.append(celda("state", ""));
		return fila;
	}
	function indiceDe(fila) {
		return Number(fila.dataset["indice"] ?? "-1");
	}
	function marcar(indice) {
		const anterior = activa;
		activa = indice;
		lista.el.setAttribute("aria-activedescendant", `pista-${indice}`);
		for (const [i, on] of [[anterior, false], [indice, true]]) {
			const f = lista.el.querySelector(`#pista-${i}`);
			if (!f) continue;
			f.classList.toggle("is-active", on);
			f.setAttribute("aria-selected", String(on));
		}
	}
	function reproducir(indice) {
		const pista = lista.items[indice];
		if (!pista) return;
		marcar(indice);
		void player.playTrack(pista.id, opciones.contexto());
	}
	function abrir(indice, x, y) {
		const pista = lista.items[indice];
		if (!pista) return;
		marcar(indice);
		abrirMenu(x, y, opcionesDePista(pista, {
			contexto: opciones.contexto,
			playlistId: opciones.playlistId,
			entryId: opciones.entryIdDe?.(pista, indice),
			alCambiar: () => {
				refrescar(true);
				opciones.alQuitar?.();
			}
		}));
	}
	// ── Teclado ─────────────────────────────────────────────────────────────
	const alTeclear = (e) => {
		const ultimo = lista.items.length - 1;
		if (ultimo < 0) return;
		switch (e.key) {
			case "ArrowDown":
				e.preventDefault();
				mover(Math.min(ultimo, activa + 1));
				break;
			case "ArrowUp":
				e.preventDefault();
				mover(Math.max(0, activa - 1));
				break;
			case "Home":
				e.preventDefault();
				mover(0);
				break;
			case "End":
				e.preventDefault();
				mover(ultimo);
				break;
			case "PageDown":
				e.preventDefault();
				mover(Math.min(ultimo, activa + porPantalla()));
				break;
			case "PageUp":
				e.preventDefault();
				mover(Math.max(0, activa - porPantalla()));
				break;
			case "Enter":
				e.preventDefault();
				reproducir(activa);
				break;
			case "ContextMenu": {
				e.preventDefault();
				const fila = lista.el.querySelector(`#pista-${activa}`);
				const caja = fila?.getBoundingClientRect();
				abrir(activa, caja?.left ?? 0, caja?.bottom ?? 0);
				break;
			}
			default: break;
		}
	};
	function porPantalla() {
		return Math.max(1, Math.floor(lista.el.clientHeight / ALTO_FILA) - 1);
	}
	/**
	* Mueve la selección y la trae a la vista.
	*
	* Sin el desplazamiento, bajar con las flechas saca la fila activa de la
	* pantalla y el foco se pierde de vista, que es peor que no tener teclado.
	*/
	function mover(indice) {
		if (indice < 0) return;
		marcar(indice);
		const arriba = indice * ALTO_FILA;
		const abajo = arriba + ALTO_FILA;
		const vistaArriba = lista.el.scrollTop;
		const vistaAbajo = vistaArriba + lista.el.clientHeight;
		if (arriba < vistaArriba) lista.el.scrollTop = arriba;
		else if (abajo > vistaAbajo) lista.el.scrollTop = abajo - lista.el.clientHeight;
	}
	lista.el.addEventListener("keydown", alTeclear);
	// ── Progreso de descarga en vivo ──────────────────────────────────────
	//
	// Solo estos dos eventos: `downloadProgress` para el porcentaje en marcha, y
	// `availabilityChanged` para los tres estados terminales (local, fallida,
	// ausente) que ya llegan acompañando a `downloadCompleted`/`downloadFailed`.
	// Nunca se sondea `library.availability` desde aquí: sería repetir la
	// petición por scroll que se quitó una vez.
	function filaDe(trackId) {
		return cuerpo.querySelector(`[data-track-id="${CSS.escape(trackId)}"]`);
	}
	const dejarProgreso = alRecibirTipo("downloadProgress", (e) => {
		const fila = filaDe(e.trackId);
		const p = fila ? piezas.get(fila) : undefined;
		if (p) pintarProgreso(p.estado, e.percent);
	});
	const dejarDisponibilidad = alRecibirTipo("availabilityChanged", (e) => {
		const fila = filaDe(e.trackId);
		const p = fila ? piezas.get(fila) : undefined;
		if (p) pintarDisponibilidad(p.estado, e.availability);
	});
	/** `conservarPosicion`: recargar tras un cambio (quitar, reordenar) sin volver arriba del todo. */
	function refrescar(conservarPosicion = false) {
		activa = -1;
		opciones.reiniciarOrigen?.();
		lista.reset(conservarPosicion);
	}
	return {
		el: lista.el,
		lista,
		refrescar,
		destroy() {
			lista.el.removeEventListener("keydown", alTeclear);
			dejarProgreso();
			dejarDisponibilidad();
			lista.destroy();
		}
	};
}
