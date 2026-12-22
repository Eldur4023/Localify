/**
* Descargas: lo que está en marcha y lo que falló, con el motivo y la forma de arreglarlo
* (reintentar, elegir otro vídeo o quitarla de la lista).
*/
import { downloads, library, search } from "../ipc/client.js";
import { alRecibir } from "../ipc/events.js";
import { alCambiarIdioma, t } from "../i18n/index.js";
import { nodo } from "../ui/dom.js";
import { botonIcono } from "../ui/icons.js";
import { mostrarError } from "../ui/error-overlay.js";
import { elegirCandidato } from "../ui/reasignar-metadatos.js";
import { motivo } from "../ui/motivo.js";
export function mountDescargasView(contenedor) {
	const el = nodo("section", "vista vista--scroll descargas");
	contenedor.replaceChildren(el);
	const cabecera = nodo("header", "descargas__cabecera");
	const titulo = nodo("h1", "editor__titulo");
	const todas = nodo("button", "boton boton--sutil");
	todas.type = "button";
	cabecera.append(titulo, todas);
	const lista = nodo("ul", "descargas__lista");
	const vacio = nodo("p", "ajustes__ayuda");
	el.append(cabecera, lista, vacio);
	let filas = [];
	let firma = "";
	let muerta = false;
	const hacer = (promesa) => promesa.then(cargar).catch((e) => mostrarError(t("error.internal"), String(e)));
	todas.addEventListener("click", () => void hacer(library.retryFailed()));
	async function otroVideo(d) {
		const elegido = await elegirCandidato(`${d.artist} ${d.title}`.trim(), {
			titulo: t("downloads.choose_video"),
			buscar: (q, n) => search.web(q, n),
			detalle: (c) => c.artistDisplay
		});
		if (elegido) await hacer(downloads.chooseVideo(d.trackId, elegido.id, elegido.durationMs));
	}
	function fila(d) {
		const li = nodo("li", "descargas__fila");
		const textos = nodo("div", "descargas__textos");
		textos.append(nodo("div", "descargas__nombre", d.title), nodo("div", "descargas__artista", d.artist));
		const fallida = d.state === "failed";
		const estado = nodo("div", "descargas__estado");
		if (fallida) {
			const m = motivo(d.lastError);
			estado.classList.add("is-fallida");
			estado.textContent = m.texto;
			estado.title = m.detalle;
		} else {
			const pct = d.state === "downloading" && d.bytesTotal > 0 ? ` ${Math.round(d.bytesDone / d.bytesTotal * 100)} %` : "";
			estado.textContent = t(`downloads.${d.state}`) + pct;
		}
		const acciones = nodo("div", "descargas__acciones");
		if (fallida) {
			acciones.append(botonIcono("refresh", t("common.retry"), () => void hacer(library.retryTrack(d.trackId)), { tamano: 18 }));
		}
		acciones.append(
			botonIcono("search", t("downloads.choose_video"), () => void otroVideo(d), { tamano: 18 }),
			botonIcono("close", t(fallida ? "downloads.dismiss" : "common.cancel"), () => void hacer(downloads.cancel(d.trackId)), { tamano: 18 })
		);
		li.append(textos, estado, acciones);
		return li;
	}
	function pintar() {
		titulo.textContent = t("downloads.title");
		todas.textContent = t("downloads.retry_all");
		todas.hidden = !filas.some((d) => d.state === "failed");
		vacio.textContent = t("downloads.empty");
		vacio.hidden = filas.length > 0;
		lista.replaceChildren(...filas.map(fila));
	}
	async function cargar() {
		const nuevas = await downloads.list();
		if (muerta) return;
		// sin cambios no se repinta: quitaría el foco (y el clic) de debajo del ratón
		const f = JSON.stringify(nuevas);
		if (f === firma) return;
		firma = f;
		filas = nuevas;
		pintar();
	}
	let pendiente = 0;
	const dejar = alRecibir((e) => {
		if (!/^(download|availability|library)/.test(e.type) || pendiente) return;
		pendiente = setTimeout(() => {
			pendiente = 0;
			void cargar().catch(() => {});
		}, 500);
	});
	pintar();
	void hacer(Promise.resolve());
	const dejarIdioma = alCambiarIdioma(pintar);
	return { destroy() {
		muerta = true;
		clearTimeout(pendiente);
		dejar();
		dejarIdioma();
		el.remove();
	} };
}
