/**
* Dónde suena (Serverify): con el equipo vinculado a un servidor, la canción es una sola para
* todos mis equipos y suena en uno de ellos (el activo). Este botón de la barra de reproducción
* abre la lista de equipos para pasar la música a otro, como "Conectar a un dispositivo" de
* Spotify; y cuando suena en otro equipo lo dice debajo del título.
*/
import { server } from "../ipc/client.js";
import { alRecibirTipo } from "../ipc/events.js";
import { dispositivoDeReproduccion } from "../ipc/transport.js";
import { t } from "../i18n/index.js";
import { abrirMenu } from "./menu.js";
import { botonIcono } from "./icons.js";
import { mostrarError } from "./error-overlay.js";
import { textoDeError } from "./texto-error.js";
import { nodo } from "./dom.js";
/** Botón + aviso "Sonando en …". `aviso` va donde quiera quien lo monta. */
export function mountSelectorDispositivo() {
	const aviso = nodo("div", "pb__dispositivo");
	aviso.hidden = true;
	const boton = botonIcono("speaker", t("devices.pick"), (e) => void abrir(e), { tamano: 18 });
	boton.hidden = true;
	function pintar(d) {
		boton.hidden = !d;
		const fuera = d && !d.here;
		boton.classList.toggle("is-active", Boolean(fuera));
		aviso.hidden = !fuera;
		if (fuera) aviso.textContent = t("devices.playing_on", { name: d.name || t("devices.other") });
	}
	async function abrir(e) {
		const r = boton.getBoundingClientRect();
		let lista;
		try {
			lista = await server.devices();
		} catch (err) {
			mostrarError(t("devices.pick"), textoDeError(err));
			return;
		}
		const opciones = lista.devices.filter((d) => d.online || d.deviceId === lista.deviceId).map((d) => {
			const este = d.deviceId === lista.deviceId;
			const nombre = este ? `${d.name || t("devices.this")} · ${t("devices.this")}` : d.name || d.deviceId;
			return {
				clave: d.deviceId,
				etiqueta: d.active ? `${nombre}  ✓` : nombre,
				icono: d.platform === "android" ? "smartphone" : "monitor",
				ejecutar: () => void server.transfer(d.deviceId).catch((x) => mostrarError(t("devices.pick"), textoDeError(x)))
			};
		});
		abrirMenu(e?.clientX ?? r.left, (e?.clientY ?? r.top) - 8, opciones);
	}
	pintar(dispositivoDeReproduccion());
	const dejar = alRecibirTipo("playbackDeviceChanged", (ev) => pintar(ev.device));
	return { boton, aviso, destroy: dejar };
}
