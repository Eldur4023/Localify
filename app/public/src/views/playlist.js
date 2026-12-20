import { page, playlists as api } from "../ipc/client.js";
import { alCambiarIdioma, t } from "../i18n/index.js";
import { mountTrackList } from "../ui/track-list.js";
import { abrirMenu } from "../ui/menu.js";
import { cambiarFoto, opcionesDePlaylist } from "../ui/opciones-playlist.js";
import { zonaDeReordenacion, zonaDeSoltado, TIPO_ENTRADA, TIPO_PISTAS } from "../ui/dnd.js";
import { botonIcono, icono } from "../ui/icons.js";
import { ponerImagenDePlaylist } from "../ui/cards.js";
import { nodo } from "../ui/dom.js";
import { alRecibir } from "../ipc/events.js";
/** Entradas por página. La lista es virtualizada: no hace falta traerla entera. */
const POR_PAGINA = 100;
export function mountPlaylistView(contenedor, ruta) {
	const playlistId = ruta.params[0] ?? "";
	const el = nodo("section", "vista vista--lista");
	const cabecera = nodo("header", "vista__header vista__header--ficha");
	const arte = nodo("div", "ficha__arte");
	arte.append(icono("music", 48));
	const texto = nodo("div", "ficha__texto");
	const titulo = nodo("h2", "vista__title");
	const cuenta = nodo("span", "vista__count");
	// La imagen se cambia pulsándola. Es donde la gente lo intenta antes de
	// buscar un botón, y así el gesto está donde está la cosa que modifica.
	arte.classList.add("ficha__arte--editable");
	arte.tabIndex = 0;
	arte.setAttribute("role", "button");
	arte.addEventListener("click", () => void cambiarFoto(accionable(), reacciones));
	arte.addEventListener("keydown", (e) => {
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			void cambiarFoto(accionable(), reacciones);
		}
	});
	const acciones = nodo("div", "ficha__acciones");
	// Un solo botón que abre el mismo menú que el clic derecho. Antes había tres,
	// dos de ellos con el icono de cerrar: uno quitaba la foto y el otro borraba
	// la playlist entera, y distinguirlos era cuestión de acertar.
	const masOpciones = botonIcono("more", "", () => {
		const caja = masOpciones.getBoundingClientRect();
		abrirOpciones(caja.left, caja.bottom);
	}, { tamano: 20 });
	acciones.append(masOpciones);
	// La descripción va entre el título y el recuento. Se oculta cuando no hay
	// ninguna —que es el caso de casi todas— en vez de dejar un hueco vacío que
	// se lee como un fallo de pintado.
	const descripcion = nodo("p", "ficha__descripcion");
	descripcion.hidden = true;
	texto.append(titulo, descripcion, cuenta, acciones);
	cabecera.append(arte, texto);
	const vacio = nodo("p", "vista__empty");
	vacio.hidden = true;
	const cuerpo = nodo("div", "vista__body");
	el.append(cabecera, vacio, cuerpo);
	contenedor.replaceChildren(el);
	let detalle = null;
	let offset = 0;
	/** Columna por la que se ve ordenada ("" = el orden de la playlist). No cambia la playlist. */
	let orden = "";
	/** Sube en cada recarga, para descartar una página pedida antes de ella. */
	let vuelta = 0;
	/** Imagen ya pintada, para no rehacerla en cada repintado. */
	let imagenPintada = "";
	const trackList = mountTrackList(cuerpo, {
		playlistId,
		conAlbum: true,
		conFecha: true,
		contexto: () => ({
			kind: "playlist",
			id: playlistId,
			sort: orden
		}),
		/** Cada pulsación: ascendente, descendente y vuelta al orden de la playlist. */
		ordenar(campo) {
			orden = orden === campo ? `-${campo}` : orden === `-${campo}` ? "" : campo;
			trackList.refrescar();
			return orden;
		},
		entryIdDe: (_pista, indice) => detalle?.entries[indice]?.entryId,
		alQuitar: () => recargar(),
		reiniciarOrigen() {
			detalle = null;
			offset = 0;
			vuelta += 1;
		},
		async cargar() {
			const mia = vuelta;
			const pagina = await api.detail(playlistId, page({
				limit: POR_PAGINA,
				offset
			}), orden);
			// De antes de una recarga: la lista también la descarta, y mezclarla aquí
			// descuadraría `entries` con las filas.
			if (mia !== vuelta) return { items: [], hasMore: false };
			if (!detalle) {
				detalle = pagina;
			} else {
				detalle.entries.push(...pagina.entries);
			}
			// `nextOffset` avanza por las filas leídas, no por las que se pudieron
			// resolver: una pista borrada del catálogo no debe repetir la página.
			offset = pagina.nextOffset ?? offset + pagina.entries.length;
			pintarCabecera();
			vacio.hidden = detalle.entries.length > 0;
			return {
				items: pagina.entries.map((e) => e.track),
				hasMore: pagina.hasMore === true
			};
		}
	});
	function pintarCabecera() {
		if (!detalle) return;
		titulo.textContent = detalle.name;
		descripcion.textContent = detalle.description ?? "";
		descripcion.hidden = !detalle.description;
		cuenta.textContent = t("library.count", { count: detalle.trackCount });
		// La imagen se rehace solo si cambió: `pintarCabecera` corre también al
		// cambiar de idioma, y sin la guarda se apilarían imágenes iguales.
		// La marca de tiempo entra en la clave porque cambiar la foto la mueve.
		const clave = `${detalle.hasOwnCover}:${detalle.updatedAt}:${detalle.coverAlbums.join(",")}`;
		if (clave !== imagenPintada) {
			imagenPintada = clave;
			arte.querySelector(".mosaico")?.remove();
			arte.querySelector(".portada")?.remove();
			ponerImagenDePlaylist(arte, detalle);
		}
	}
	function recargar() {
		trackList.refrescar(true);
	}
	/** Lo que las acciones necesitan saber de esta playlist. */
	function accionable() {
		return {
			id: playlistId,
			name: detalle?.name ?? "",
			hasOwnCover: detalle?.hasOwnCover ?? false,
			description: detalle?.description ?? null,
			sort: orden
		};
	}
	const reacciones = {
		alCambiar: () => recargar(),
		alBorrar: () => {
			globalThis.location.hash = "#/library";
		}
	};
	function abrirOpciones(x, y) {
		if (!detalle) return;
		abrirMenu(x, y, opcionesDePlaylist(accionable(), reacciones));
	}
	// ── Arrastrar y soltar ──────────────────────────────────────────────────
	/** Soltar pistas desde fuera las añade al final. Las filas de aquí también llevan
	 * `TIPO_PISTAS` (para la barra lateral): sin ignorarlas, reordenar las duplicaría. */
	const dejarSoltado = zonaDeSoltado(cuerpo, TIPO_PISTAS, async (ids) => {
		await api.addTracks(playlistId, ids, null);
		recargar();
	}, TIPO_ENTRADA);
	/** Arrastrar dentro reordena, salvo que se esté viendo ordenada por una columna. */
	const dejarReorden = zonaDeReordenacion(cuerpo, (destino) => orden === "" && destino instanceof Element ? destino.closest(".track") : null, (fila) => Number(fila.dataset["indice"] ?? "0"), async (entryId, indice) => {
		// Movimiento optimista: la fila salta ya y la recarga confirma. Se puede
		// porque reordenar es un solo `UPDATE` y no falla salvo que la
		// playlist haya desaparecido.
		//
		// Hay que mover las dos copias: `entries` guarda los identificadores de
		// entrada —que la lista necesita para el menú— y la lista guarda las
		// pistas. Mover solo una las descuadraría.
		const desde = detalle?.entries.findIndex((e) => e.entryId === entryId) ?? -1;
		// El backend cuenta el destino con la entrada ya sacada de la lista.
		const destino = desde >= 0 && indice > desde ? indice - 1 : indice;
		if (desde >= 0 && detalle) {
			const [movida] = detalle.entries.splice(desde, 1);
			if (movida) {
				detalle.entries.splice(destino, 0, movida);
			}
			trackList.lista.move(desde, indice);
		}
		// Sin recarga si sale bien: ya se pintó el movimiento, y volver a pedirlo
		// todo al backend es lo que deshacía el gesto suave (reinicia el scroll y
		// vuelve a poblar la lista virtualizada de cero). Solo hace falta corregir
		// la vista si el `UPDATE` falla de verdad.
		try {
			await api.reorder(playlistId, entryId, destino);
		} catch (error) {
			console.error("Fallo al reordenar la playlist, recargando", error);
			recargar();
		}
	});
	function etiquetas() {
		vacio.textContent = t("playlist.empty");
		masOpciones.setAttribute("aria-label", t("common.more"));
		masOpciones.title = t("common.more");
		arte.setAttribute("aria-label", t("playlist.cover"));
		arte.title = t("playlist.cover");
		pintarCabecera();
		trackList.lista.refresh();
	}
	// Un cambio hecho fuera de esta vista (menú de la barra lateral, otro equipo) también la repinta.
	const dejarEventos = alRecibir((evento) => {
		if (evento.type === "playlistChanged" && evento.kind !== "reordered") recargar();
	});
	etiquetas();
	const dejarIdioma = alCambiarIdioma(etiquetas);
	return { destroy() {
		dejarIdioma();
		dejarEventos();
		dejarSoltado();
		dejarReorden();
		trackList.destroy();
		el.remove();
	} };
}
