/**
* Punto de entrada del frontend: monta el armazón —barra lateral, barra superior y
* reproductor— y cede el contenido al router. Pinta datos y emite comandos; las
* decisiones viven en el backend. Módulos ES nativos, sin bundler.
*
* El armazón no se desmonta: solo cambia el contenido. La barra de reproducción vive
* fuera del router (desmontarla cortaría la música) y la lateral para no pedir las
* playlists en cada navegación.
*/
import { alRecibirTipo, iniciar } from "./ipc/events.js";
import { arrancarAudioWeb } from "./shell/web-audio.js";
import { crearRouter } from "./router.js";
import { mountAnchoLateral } from "./shell/ancho-lateral.js";
import { mountSidebar } from "./shell/sidebar.js";
import { mountTopBar } from "./shell/topbar.js";
import { mountPlayerBar } from "./shell/player.js";
import { mountQueuePanel } from "./shell/queue-panel.js";
import { mountNowPlaying } from "./shell/now-playing.js";
import { mountTabs } from "./shell/tabs.js";
import { mountGestos } from "./shell/gestos.js";
import { mountAlbumView } from "./views/album.js";
import { mountArtistView } from "./views/artist.js";
import { mountHomeView } from "./views/home.js";
import { mountLibraryView } from "./views/library.js";
import { mountLikedView } from "./views/liked.js";
import { mountPlaylistView } from "./views/playlist.js";
import { mountSearchView } from "./views/search.js";
import { alCambiarIdioma, t } from "./i18n/index.js";
import { instalarCapturaDeErrores, mostrarError } from "./ui/error-overlay.js";
import { confirmar } from "./ui/dialogo.js";
import { avisar } from "./ui/aviso.js";
import { vigilarActualizaciones } from "./ui/actualizacion.js";
/**
* Quita el menú contextual del navegador donde no hay uno propio.
*
* Localify es una aplicación de escritorio; que un clic derecho en cualquier
* hueco saque "Recargar", "Ver código fuente" o "Inspeccionar" delata que
* debajo hay un WebView y ofrece acciones que no significan nada aquí. Además
* el texto no es seleccionable fuera de los campos (ver `base.css`), así que ni
* siquiera aparece "Copiar": el menú sale prácticamente vacío.
*
* ## Donde sí se deja
*
* En los campos de texto. Ahí el menú nativo trae cortar, copiar, pegar y las
* sugerencias del corrector, que son de verdad útiles y que reimplementar
* costaría mucho más de lo que valen.
*
* ## Por qué en la fase de burbuja
*
* Los menús propios llaman a `preventDefault` en su propio manejador. Este
* corre después, y volver a llamarlo sobre un evento ya cancelado no hace nada:
* no hay que distinguir entre "ya lo maneja alguien" y "no lo maneja nadie".
*/
function quitarMenuDelNavegador() {
	document.addEventListener("contextmenu", (e) => {
		const destino = e.target;
		if (!(destino instanceof HTMLElement)) {
			e.preventDefault();
			return;
		}
		const editable = destino.isContentEditable || destino instanceof HTMLInputElement || destino instanceof HTMLTextAreaElement;
		if (!editable) e.preventDefault();
	});
}
/** Marca el body mientras un campo de texto tiene el foco (CSS: oculta las pestañas); evita `:has()`, caro en cada cambio de foco. */
function vigilarTeclado() {
	const campo = (e) => e.target instanceof HTMLInputElement && e.target.type !== "range";
	document.addEventListener("focusin", (e) => { if (campo(e)) document.body.classList.add("teclado-abierto"); });
	document.addEventListener("focusout", (e) => { if (campo(e)) document.body.classList.remove("teclado-abierto"); });
}
/** Busca un contenedor obligatorio del armazón. */
function contenedor(id) {
	const el = document.getElementById(id);
	if (!el) {
		// El HTML lo sirve el propio binario, así que esto solo puede ocurrir si
		// alguien edita index.html. Fallar en voz alta ahorra media hora.
		throw new Error(`falta el contenedor #${id} en index.html`);
	}
	return el;
}
/**
* Vista cargada bajo demanda: el módulo (y sus dependencias) se descarga al
* entrar por primera vez. Devuelve de inmediato algo desmontable, así que el
* router no necesita saber que es asíncrona.
*/
function perezosa(cargar) {
	return (c, r) => {
		let muerta = false;
		let vista = null;
		cargar().then((montar) => {
			if (!muerta) vista = montar(c, r);
		}).catch((e) => mostrarError("no se pudo cargar la vista", String(e)));
		return { destroy() {
			muerta = true;
			vista?.destroy();
		},
		get sucio() { return vista?.sucio === true; } };
	};
}
function main() {
	// Lo primero: sin esto, un fallo de montaje deja la ventana a medio pintar y
	// sin decir por qué.
	instalarCapturaDeErrores();
	quitarMenuDelNavegador();
	vigilarTeclado();
	// El ancho de la barra lateral se aplica antes de montar nada: hacerlo
	// después dejaría un fotograma con la barra en su ancho de fábrica.
	// No se guarda el resultado: el armazón no se desmonta nunca, así que no hay
	// nadie a quien devolvérselo.
	const armazon = document.querySelector(".app");
	if (armazon) mountAnchoLateral(armazon);
	const vista = contenedor("view");
	const barraLateral = contenedor("sidebar");
	const barraSuperior = contenedor("topbar");
	const reproductor = contenedor("player");
	// Los eventos se enganchan antes que nada: una descarga que termine mientras
	// se monta la interfaz debe llegar igual.
	void iniciar();
	// En el móvil quien suena es el WebView (no hay motor nativo): el shim se
	// activa solo si /api/capabilities lo dice.
	void arrancarAudioWeb();
	vigilarActualizaciones();
	const router = crearRouter(vista, {
		home: (c) => mountHomeView(c),
		search: (c, r) => mountSearchView(c, r),
		library: (c) => mountLibraryView(c),
		liked: (c) => mountLikedView(c),
		playlist: (c, r) => mountPlaylistView(c, r),
		album: (c, r) => mountAlbumView(c, r),
		artist: (c, r) => mountArtistView(c, r),
		profile: perezosa(() => import("./views/perfil.js").then((m) => m.mountPerfilView)),
		settings: perezosa(() => import("./views/settings.js").then((m) => m.mountSettingsView)),
		editor: perezosa(() => import("./views/editor.js").then((m) => m.mountEditorView)),
		downloads: perezosa(() => import("./views/descargas.js").then((m) => m.mountDescargasView))
	}, "home", () => confirmar(t("editor.leave"), t("editor.leave_do"), t("editor.leave_confirm")));
	// Una canción que no se pudo reproducir se salta: que se sepa por qué ha cambiado.
	alRecibirTipo("trackSkipped", (e) => avisar(t("player.skipped", { title: e.title })));
	const sidebar = mountSidebar(barraLateral, router);
	const topbar = mountTopBar(barraSuperior, router);
	const tabs = mountTabs(armazon, router);
	// Cola y vista ampliada cuelgan del armazón, no del router: se abren encima
	// de lo que haya y siguen abiertas al navegar (ver sus cabeceras).
	const cola = mountQueuePanel(document.body);
	const ampliada = mountNowPlaying(document.body);
	mountGestos(document.querySelector(".app"), ampliada);
	// Botón atrás de Android (MainActivity): primero cierra lo que esté encima —cola,
	// vista de la canción, cajón—; solo si no hay nada, navega hacia atrás de verdad.
	globalThis.__localifyAtras = () => {
		if (cola.abierto()) cola.cerrar();
		else if (ampliada.abierta()) ampliada.cerrar();
		else if (armazon?.classList.contains("is-drawer-abierto")) armazon.classList.remove("is-drawer-abierto");
		else return false;
		return true;
	};
	// El reproductor va en su propio `try`: si fallara, la aplicacion seguiria
	// siendo navegable, que es mejor que una ventana en blanco.
	try {
		mountPlayerBar(reproductor, {
			alAbrirCola: () => cola.alternar(),
			alAmpliar: () => ampliada.alternar()
		});
	} catch (e) {
		mostrarError("no se pudo montar el reproductor", String(e));
	}
	/** Título de la vista actual, para la barra superior. */
	function tituloDe(ruta) {
		switch (ruta.nombre) {
			case "home": return t("home.title");
			case "liked": return t("liked.title");
			case "playlist": return t("playlist.title");
			case "search": return t("search.title");
			case "settings": return t("settings.title");
			case "profile": return t("nav.profile");
			case "downloads": return t("downloads.title");
			case "editor": return t("editor.title");
			case "album": return t("album.title");
			case "artist": return t("artist.title");
			default: return t("library.title");
		}
	}
	function sincronizar(ruta) {
		sidebar.marcar(ruta.nombre, ruta.params[0]);
		tabs.marcar(ruta.nombre);
		topbar.titulo(tituloDe(ruta));
	}
	router.alNavegar(sincronizar);
	sincronizar(router.actual());
	// El título de la barra superior se calcula al navegar, así que cambiar de
	// idioma sin navegar lo dejaría en el anterior: es el único texto de la
	// interfaz que no se registra como traducible, porque depende de la ruta.
	alCambiarIdioma(() => sincronizar(router.actual()));
}
// El script es un módulo diferido: el DOM ya está listo cuando se ejecuta.
main();
