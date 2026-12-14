/**
* Ajustes › Cuenta: el servidor personal (Serverify). Sin vincular, el formulario para vincular
* este equipo (dirección, puerto y el código del servidor); vinculado, la conexión, mis equipos
* (dónde suena la música y cuáles están en línea) y la nube. El perfil vive en la vista Perfil.
*/
import { server } from "../ipc/client.js";
import { t } from "../i18n/index.js";
import { textoDeError } from "../ui/texto-error.js";
import { mostrarError } from "../ui/error-overlay.js";
import { botonIcono, icono } from "../ui/icons.js";
import { nodo } from "../ui/dom.js";
/** Sección con título y filas; mismas clases que el resto de Ajustes. */
export function seccion(titulo, descripcion) {
	const s = nodo("section", "ajustes__seccion");
	const cab = nodo("div", "ajustes__cabecera");
	cab.append(nodo("h3", "ajustes__titulo", titulo));
	if (descripcion) cab.append(nodo("p", "ajustes__subtitulo", descripcion));
	const cuerpo = nodo("div", "ajustes__cuerpo");
	s.append(cab, cuerpo);
	return { s, cuerpo };
}
/** Fila: título y ayuda a la izquierda, control a la derecha. */
export function fila(titulo, ayuda, control) {
	const f = nodo("div", "ajuste");
	const texto = nodo("div", "ajuste__texto");
	texto.append(nodo("strong", "", titulo));
	if (ayuda) texto.append(nodo("span", "", ayuda));
	f.append(texto);
	if (control) f.append(control);
	return f;
}
function interruptor(valor, alCambiar) {
	const i = nodo("input", "interruptor");
	i.type = "checkbox";
	i.checked = valor;
	i.addEventListener("change", () => void Promise.resolve(alCambiar(i.checked)).catch((e) => {
		i.checked = !i.checked;
		mostrarError(t("error.internal"), textoDeError(e));
	}));
	return i;
}
function filaInterruptor(titulo, ayuda, valor, alCambiar) {
	const f = fila(titulo, ayuda, interruptor(valor, alCambiar));
	f.classList.add("ajuste--pulsable");
	return f;
}
/** Botón con estado de carga; los errores salen en `aviso` si se da, o en el overlay. */
export function boton(texto, clase, accion, aviso) {
	const b = nodo("button", `boton ${clase ?? ""}`, texto);
	b.type = "button";
	b.addEventListener("click", () => void (async () => {
		b.disabled = true;
		if (aviso) aviso.textContent = "";
		try {
			await accion();
		} catch (e) {
			if (aviso) aviso.textContent = textoDeError(e);
			else mostrarError(t("error.internal"), textoDeError(e));
		}
		b.disabled = false;
	})());
	return b;
}
function campoTexto(etiqueta, valor, opciones = {}) {
	const l = nodo("label", "dialogo__campo");
	const i = nodo("input", "dialogo__input");
	i.value = valor ?? "";
	Object.assign(i, opciones);
	l.append(nodo("span", "", etiqueta), i);
	return { l, i };
}
/** "visto hace 5 min" */
function haceTiempo(s) {
	const n = s < 3600 ? Math.max(1, Math.round(s / 60)) : s < 86400 ? Math.round(s / 3600) : Math.round(s / 86400);
	return t("devices.seen_ago", { time: `${n} ${s < 3600 ? "min" : s < 86400 ? "h" : "d"}` });
}
/**
* Formulario para vincular este equipo a un servidor. `alVincular` se llama al conseguirlo.
* Lo usan esta pestaña y la vista Perfil.
*/
export function formularioVinculo(estado, alVincular) {
	const { s, cuerpo } = seccion(t("server.pair_title"), t("server.pair_help"));
	const form = nodo("form", "vincular");
	const host = campoTexto(t("server.host"), estado?.host, { placeholder: "192.168.1.10", required: true, autocomplete: "off" });
	const puerto = campoTexto(t("server.port"), String(estado?.port || 8787), { type: "number", min: 1, max: 65535, required: true });
	const codigo = campoTexto(t("server.code"), "", { required: true, autocomplete: "off", spellcheck: false });
	const aviso = nodo("p", "ajustes__ayuda ajustes__ayuda--aviso");
	if (estado?.serverVersion) aviso.textContent = t("error.server_version_detail", { server: estado.serverVersion, app: estado.appVersion });
	const enviar = nodo("button", "boton", t("server.pair"));
	enviar.type = "submit";
	form.append(host.l, puerto.l, codigo.l, enviar, aviso);
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		void (async () => {
			enviar.disabled = true;
			aviso.textContent = t("server.pairing");
			try {
				await server.connect(host.i.value.trim(), Number(puerto.i.value), codigo.i.value.trim());
				aviso.textContent = "";
				alVincular();
			} catch (err) {
				aviso.textContent = textoDeError(err);
			}
			enviar.disabled = false;
		})();
	});
	cuerpo.append(form);
	return s;
}
function seccionConexion(estado, recargar) {
	const { s, cuerpo } = seccion(t("server.title"));
	const conexion = estado.reachable ? t("server.connected") : t("server.unreachable");
	const punto = nodo("span", `social__equipo-icono${estado.reachable ? " is-linea" : ""}`);
	punto.append(icono("cloud", 20));
	const f = fila(`${estado.host}:${estado.port}`, conexion, punto);
	const nombre = nodo("input", "dialogo__input");
	nombre.value = estado.deviceName;
	nombre.maxLength = 60;
	nombre.setAttribute("aria-label", t("devices.this_name"));
	nombre.addEventListener("change", () => void server.renameDevice(nombre.value.trim() || estado.deviceName).catch((e) => mostrarError(t("error.internal"), textoDeError(e))));
	cuerpo.append(f, fila(t("devices.this_name"), t("devices.this_name_help"), nombre), fila(t("server.disconnect"), t("server.disconnect_help"), boton(t("server.disconnect"), "boton--peligro", async () => {
		await server.disconnect();
		recargar();
	})));
	return s;
}
async function seccionEquipos() {
	const { s, cuerpo } = seccion(t("devices.title"), t("devices.help"));
	let info;
	try {
		info = await server.devices();
	} catch (e) {
		cuerpo.append(nodo("p", "ajustes__ayuda ajustes__ayuda--aviso", textoDeError(e)));
		return s;
	}
	const pintarCuerpo = () => {
		cuerpo.replaceChildren();
		for (const d of info.devices) {
			const este = d.deviceId === info.deviceId;
			const f = nodo("div", "social__equipo");
			const ico = nodo("span", `social__equipo-icono${d.online ? " is-linea" : ""}`);
			ico.append(icono(d.platform === "android" ? "smartphone" : "monitor", 20));
			const texto = nodo("span", "social__texto");
			const nombre = este ? `${d.name || t("devices.this")} · ${t("devices.this")}` : d.name || d.deviceId;
			const sub = d.active ? t("devices.playing_here") : d.online ? t("devices.online") : haceTiempo(d.agoS);
			texto.append(nodo("strong", "", nombre), nodo("span", "social__sub", sub));
			f.append(ico, texto);
			if (d.online && !d.active) {
				f.append(boton(t("devices.play_there"), "boton--sutil", async () => {
					await server.transfer(d.deviceId);
					info = await server.devices();
					pintarCuerpo();
				}));
			}
			if (!este) {
				f.append(botonIcono("trash", t("devices.remove"), () => void server.removeDevice(d.deviceId).then(() => {
					info.devices = info.devices.filter((x) => x.deviceId !== d.deviceId);
					pintarCuerpo();
				}).catch((e) => mostrarError(t("error.internal"), textoDeError(e))), { tamano: 18 }));
			}
			cuerpo.append(f);
		}
	};
	pintarCuerpo();
	return s;
}
function seccionNube(estado) {
	const { s, cuerpo } = seccion(t("server.cloud_title"), t("server.cloud_help"));
	cuerpo.append(filaInterruptor(t("server.upload"), t("server.upload_help"), estado.upload, async (v) => {
		await server.setUpload(v);
		estado.upload = v;
	}));
	cuerpo.append(filaInterruptor(t("server.stream"), t("server.stream_help"), estado.stream, async (v) => {
		await server.setStream(v);
		estado.stream = v;
	}));
	const aviso = nodo("p", "ajustes__ayuda");
	const acciones = nodo("div", "ajustes__acciones");
	acciones.append(boton(t("server.cloud_pull"), "boton--sutil", async () => {
		aviso.textContent = t("server.pulling");
		const r = await server.pull();
		aviso.textContent = t("server.cloud_result", { had: r.alreadyHad, queued: r.queued, playlists: r.playlists });
	}, aviso), boton(t("server.contribute"), "boton--sutil", async () => {
		let desde = 0;
		let subidas = 0;
		let existentes = 0;
		for (;;) {
			const r = await server.syncLibrary(desde);
			subidas += r.uploaded;
			existentes += r.alreadyThere;
			aviso.textContent = t("server.contribute_progress", { uploaded: subidas, existing: existentes });
			if (r.done) break;
			desde = r.next;
		}
	}, aviso));
	cuerpo.append(acciones, aviso);
	return s;
}
/** Pinta la pestaña en `panel`. `recargar` vuelve a pintarla (tras vincular o desvincular). */
export async function pintarCuenta(panel, recargar) {
	let estado;
	try {
		estado = await server.status();
	} catch (e) {
		panel.append(nodo("p", "ajustes__ayuda ajustes__ayuda--aviso", textoDeError(e)));
		return;
	}
	if (!estado.host || !estado.paired) {
		panel.append(formularioVinculo(estado, recargar));
		return;
	}
	panel.append(seccionConexion(estado, recargar));
	if (!estado.reachable) {
		if (estado.serverVersion) panel.append(nodo("p", "ajustes__ayuda ajustes__ayuda--aviso", t("error.server_version_detail", { server: estado.serverVersion, app: estado.appVersion })));
		return;
	}
	panel.append(await seccionEquipos(), seccionNube(estado));
}
