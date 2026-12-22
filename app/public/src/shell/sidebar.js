/**
* Barra lateral: navegación y playlists.
*
* Persiste entre vistas —el router solo reemplaza el contenido— y es también
* el destino de arrastre: soltar una canción sobre una playlist la añade, que
* es como funciona en Spotify y lo que la gente intenta sin que nadie se lo
* diga.
*/
import { playlists as api } from "../ipc/client.js";
import { alRecibir } from "../ipc/events.js";
import { alCambiarIdioma, t } from "../i18n/index.js";
import { icono } from "../ui/icons.js";
import { pedirTexto, pedirTextoConImagen } from "../ui/dialogo.js";
import { mostrarError } from "../ui/error-overlay.js";
import { ponerImagenDePlaylist } from "../ui/cards.js";
import { abrirMenu } from "../ui/menu.js";
import { opcionesDePlaylist } from "../ui/opciones-playlist.js";
import { arrastrable, reordenable, zonaDeReordenacion, zonaDeSoltado, TIPO_PISTAS, TIPO_PLAYLIST } from "../ui/dnd.js";
import { nodo } from "../ui/dom.js";
import { elegirImagen } from "../ui/recortar-imagen.js";
export function mountSidebar(contenedor, router) {
	contenedor.replaceChildren();
	// ── Navegación principal ────────────────────────────────────────────────
	const nav = nodo("ul", "sidebar__nav");
	nav.setAttribute("role", "list");
	const entradas = [
		{
			ruta: "home",
			clave: "nav.home",
			icono: "home"
		},
		{
			ruta: "search",
			clave: "nav.search",
			icono: "search"
		},
		{
			ruta: "library",
			clave: "nav.library",
			icono: "library"
		},
		{
			ruta: "downloads",
			clave: "downloads.title",
			icono: "download"
		},
		{
			ruta: "profile",
			clave: "nav.profile",
			icono: "user"
		},
		// Solo en el cajón del móvil (CSS): allí la barra superior no tiene Ajustes.
		{
			ruta: "settings",
			clave: "nav.settings",
			icono: "settings",
			soloMovil: true
		}
	];
	const botones = new Map();
	for (const entrada of entradas) {
		const li = document.createElement("li");
		if (entrada.soloMovil) li.className = "solo-movil";
		const a = nodo("a", "sidebar__item");
		a.href = `#/${entrada.ruta}`;
		a.append(icono(entrada.icono, 22));
		const texto = document.createElement("span");
		a.append(texto);
		li.append(a);
		nav.append(li);
		botones.set(entrada.ruta, a);
		const etiquetar = () => {
			texto.textContent = t(entrada.clave);
			// El globo cubre el caso de la barra colapsada, donde el texto está
			// oculto para la vista pero sigue ahí para quien lee la pantalla.
			a.title = texto.textContent;
		};
		etiquetar();
		a.dataset["clave"] = entrada.clave;
	}
	// ── Cabecera de playlists ───────────────────────────────────────────────
	const cabecera = nodo("div", "sidebar__header");
	const titulo = document.createElement("span");
	const nueva = document.createElement("button");
	nueva.type = "button";
	nueva.className = "bicono";
	nueva.append(icono("plus", 18));
	// Un menú y no dos botones: crear e importar son la misma intención —quiero
	// una lista nueva— y poner dos iconos casi iguales obliga a acertar cuál es
	// cuál antes de saber que existen los dos.
	nueva.addEventListener("click", (e) => {
		const caja = nueva.getBoundingClientRect();
		abrirMenu(caja.left, caja.bottom, [{
			clave: "crear",
			etiqueta: t("playlist.create"),
			icono: "plus",
			ejecutar: () => void crear()
		}, {
			clave: "importar",
			etiqueta: t("playlist.import"),
			ejecutar: () => void importar()
		}]);
		e.stopPropagation();
	});
	cabecera.append(titulo, nueva);
	// ── Lista de playlists ──────────────────────────────────────────────────
	const lista = nodo("ul", "sidebar__playlists");
	lista.setAttribute("role", "list");
	const liked = document.createElement("li");
	const likedLink = nodo("a", "sidebar__item sidebar__item--liked");
	likedLink.href = "#/liked";
	likedLink.append(icono("heart-filled", 18));
	const likedTexto = document.createElement("span");
	likedLink.append(likedTexto);
	liked.append(likedLink);
	botones.set("liked", likedLink);
	const bloque = nodo("div", "sidebar__block");
	bloque.append(cabecera, lista);
	contenedor.append(nav, bloque);
	function etiquetas() {
		titulo.textContent = t("library.playlists");
		nueva.setAttribute("aria-label", t("playlist.new"));
		nueva.title = t("playlist.new");
		likedTexto.textContent = t("nav.liked");
		likedLink.title = likedTexto.textContent;
		for (const [ruta, a] of botones) {
			const clave = a.dataset["clave"];
			if (clave) {
				const span = a.querySelector("span");
				if (span) span.textContent = t(clave);
			}
			void ruta;
		}
	}
	etiquetas();
	const dejarIdioma = alCambiarIdioma(etiquetas);
	async function crear() {
		const respuesta = await pedirTextoConImagen({
			titulo: t("playlist.create"),
			etiqueta: t("playlist.name"),
			valor: t("playlist.new"),
			aceptar: t("playlist.create"),
			maxLength: 100,
			imagen: {
				etiqueta: t("playlist.cover_choose"),
				elegir: () => elegirImagen()
			}
		});
		if (!respuesta) return;
		try {
			const creada = await api.create(respuesta.texto);
			// La portada va después de crear porque necesita el identificador. Si
			// fallara —una imagen corrupta, un disco lleno— la playlist ya existe y
			// se puede volver a intentar desde su ficha: perderla por la foto sería
			// castigar el intento de decorarla.
			if (respuesta.imagen) {
				try {
					await api.uploadCover(creada.id, respuesta.imagen);
				} catch {}
			}
			refrescar();
			router.ir(`playlist/${creada.id}`);
		} catch {}
	}
	/**
	* Trae una lista pública pegando su enlace.
	*
	* El destino lo decide la URL —Spotify o YouTube Music—, así que aquí no hay
	* que elegir el origen: se pega y ya. De Spotify funciona sin credenciales
	* leyendo su página pública; con credenciales viene además la descripción.
	*/
	async function importar() {
		const enlace = await pedirTexto({
			titulo: t("playlist.import"),
			etiqueta: t("playlist.import_url"),
			aceptar: t("playlist.import"),
			maxLength: 300
		});
		if (!enlace) return;
		try {
			await api.import(enlace);
		} catch (e) {
			mostrarError(t("playlist.import_failed"), String(e));
		}
	}
	/** Copia mutable de lo último pintado, para reordenar sin repintar todo. */
	let ordenActual = [];
	/** Un nodo por playlist, por id: pintar solo toca lo que cambió. */
	const nodos = new Map();
	function crearNodo(p) {
		const n = { p, clave: "" };
		n.li = document.createElement("li");
		n.a = nodo("a", "sidebar__item");
		n.a.href = `#/playlist/${p.id}`;
		n.a.dataset["playlistId"] = p.id;
		// Miniatura en vez del icono genérico: en una barra con diez playlists,
		// diez notas musicales iguales no distinguen ninguna.
		n.arte = nodo("span", "sidebar__arte");
		n.nombre = document.createElement("span");
		n.a.append(n.arte, n.nombre);
		// Los manejadores leen `n.p`, que se actualiza en cada pintado.
		n.quitar = [
			// Soltar pistas encima las añade.
			zonaDeSoltado(n.a, TIPO_PISTAS, async (ids) => {
				await api.addTracks(n.p.id, ids, null);
				refrescar();
			}),
			// Arrastrar la propia fila reordena la lista de playlists.
			reordenable(n.a, () => n.p.id, TIPO_PLAYLIST)
		];
		// Las mismas opciones que en su ficha.
		n.a.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			abrirMenu(e.clientX, e.clientY, opcionesDePlaylist(n.p, {
				alCambiar: refrescar,
				alBorrar: () => {
					refrescar();
					// Si se borró la que estaba abierta, la pantalla se queda
					// enseñando algo que ya no existe.
					if (globalThis.location.hash === `#/playlist/${n.p.id}`) {
						router.ir("library");
					}
				}
			}));
		});
		n.li.append(n.a);
		botones.set(`playlist:${p.id}`, n.a);
		return n;
	}
	function actualizarNodo(n, p) {
		n.p = p;
		n.nombre.textContent = p.name;
		// Con la barra colapsada el texto no se ve: el globo es lo único que queda.
		n.a.title = p.name;
		// La imagen se rehace solo si cambió (como en la ficha de la playlist).
		const clave = `${p.hasOwnCover}:${p.updatedAt}:${(p.coverAlbums ?? []).join(",")}`;
		if (clave === n.clave) return;
		n.clave = clave;
		n.arte.replaceChildren(icono("music", 20));
		ponerImagenDePlaylist(n.arte, p, true);
	}
	function pintar(items) {
		ordenActual = [...items];
		const vivos = new Set();
		let previo = liked;
		if (liked.parentNode !== lista) lista.prepend(liked);
		for (const p of ordenActual) {
			vivos.add(p.id);
			let n = nodos.get(p.id);
			if (!n) {
				n = crearNodo(p);
				nodos.set(p.id, n);
			}
			actualizarNodo(n, p);
			if (previo.nextSibling !== n.li) previo.after(n.li);
			previo = n.li;
		}
		for (const [id, n] of nodos) {
			if (vivos.has(id)) continue;
			for (const q of n.quitar) q();
			n.li.remove();
			botones.delete(`playlist:${id}`);
			nodos.delete(id);
		}
	}
	/**
	* Cuenta las llamadas a `refrescar()`, para descartar una respuesta vieja.
	*
	* Sin esto, borrar o renombrar dos playlists seguidas dispara dos
	* `playlistChanged` casi a la vez, y si sus dos `api.list()` no vuelven en
	* el mismo orden en que se lanzaron, la respuesta más vieja pinta encima de
	* la más nueva: la barra mostraría un instante algo ya borrado, o el nombre
	* de antes de renombrar.
	*/
	let peticion = 0;
	function refrescar() {
		const miPeticion = peticion += 1;
		void api.list().then((items) => {
			if (miPeticion !== peticion) return;
			pintar(items);
		}).catch(() => {
			// Sin playlists la barra sigue siendo navegable.
		});
	}
	/**
	* Arrastrar una playlist sobre otra reordena la barra lateral.
	*
	* Igual que en la ficha de una playlist: se mueve el nodo ya existente
	* (`before`/`append`, sin tocar el resto) en vez de repintar la lista
	* entera, que es lo que producía el salto al reordenar canciones —aquí no
	* hay lista virtualizada, pero repintar seguiría destruyendo y recreando
	* todos los nodos, con el parpadeo de imagen que eso conlleva.
	*/
	const dejarReordenPlaylists = zonaDeReordenacion(lista, (destino) => destino instanceof Element ? destino.closest(".sidebar__item[data-playlist-id]") : null, (fila) => [...lista.querySelectorAll(".sidebar__item[data-playlist-id]")].indexOf(fila), async (playlistId, indice) => {
		const desde = ordenActual.findIndex((p) => p.id === playlistId);
		if (desde < 0) return;
		const anclas = [...lista.querySelectorAll(".sidebar__item[data-playlist-id]")];
		const nodoMovido = anclas[desde]?.closest("li");
		const [movida] = ordenActual.splice(desde, 1);
		if (movida && nodoMovido) {
			const destinoFinal = indice > desde ? indice - 1 : indice;
			ordenActual.splice(destinoFinal, 0, movida);
			const restantes = anclas.filter((_, i) => i !== desde).map((a) => a.closest("li"));
			const referencia = restantes[destinoFinal] ?? null;
			if (referencia) referencia.before(nodoMovido);
			else lista.append(nodoMovido);
		}
		// Optimista, como el reordenamiento de canciones: solo se recarga si el
		// backend falla de verdad (un único `UPDATE`).
		try {
			await api.reorderList(playlistId, indice);
		} catch (error) {
			console.error("Fallo al reordenar la playlist, recargando", error);
			refrescar();
		}
	}, TIPO_PLAYLIST);
	refrescar();
	/**
	* La lista se rehace cuando el dominio dice que cambió.
	*
	* Antes solo se refrescaba desde el botón de crear, que llamaba a
	* `refrescar()` a mano. Todo lo demás —borrar, renombrar, añadir canciones—
	* pasa en otras pantallas, y la barra se quedaba enseñando una playlist que
	* ya no existía hasta recargar la ventana. El backend ya publicaba el aviso;
	* aquí nadie lo escuchaba.
	*/
	const dejarEventos = alRecibir((evento) => {
		if (evento.type === "playlistImportFinished") {
			refrescar();
			return;
		}
		// "reordered" ya se aplicó de forma optimista al soltar (más arriba):
		// repintar aquí sería exactamente el repintado innecesario que el
		// movimiento optimista evita, solo que un instante después.
		if (evento.type === "playlistChanged" && evento.kind !== "reordered") {
			refrescar();
		}
	});
	return {
		refrescar,
		marcar(nombre, param) {
			const clave = nombre === "playlist" && param ? `playlist:${param}` : nombre;
			for (const [k, a] of botones) {
				const activo = k === clave;
				a.classList.toggle("is-active", activo);
				if (activo) a.setAttribute("aria-current", "page");
				else a.removeAttribute("aria-current");
			}
		},
		destroy() {
			dejarIdioma();
			dejarEventos();
			dejarReordenPlaylists();
			for (const n of nodos.values()) for (const q of n.quitar) q();
			nodos.clear();
			contenedor.replaceChildren();
		}
	};
}
// Reexportado para que las vistas puedan marcar pistas como arrastrables sin
// importar el módulo de arrastre por su cuenta.
export { arrastrable };
