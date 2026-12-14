/**
* Perfil: mi perfil en el servidor personal (Serverify), el mismo en todos mis equipos. Cabecera
* editable en el sitio (nombre, bio, foto y fondo, con recorte) y lo más escuchado en 90 días.
* Sin servidor vinculado, aquí se vincula (el mismo formulario que Ajustes › Cuenta).
*/
import { player, server } from "../ipc/client.js";
import { t } from "../i18n/index.js";
import { textoDeError } from "../ui/texto-error.js";
import { mostrarError } from "../ui/error-overlay.js";
import { icono } from "../ui/icons.js";
import { ponerPortadaDePista } from "../ui/cards.js";
import { colorDePortada } from "../ui/color.js";
import { recortarImagen } from "../ui/recortar-imagen.js";
import { nodo } from "../ui/dom.js";
import { formularioVinculo, seccion } from "./cuenta.js";
import { abrirAjustes } from "./settings.js";
/** Tiempo escuchado: "2 h 05 min" o "12 min". */
function tiempo(ms) {
	const min = Math.round((ms || 0) / 6e4);
	return min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min` : `${min} min`;
}
export function mountPerfilView(contenedor) {
	const el = nodo("section", "vista vista--scroll ajustes social");
	contenedor.replaceChildren(el);
	let destruida = false;
	let version = Date.now();
	/** Elige una imagen, la recorta (`aspecto` ancho/alto) y la sube como foto o fondo. */
	function cambiarImagen(kind, salida, aspecto) {
		const archivo = nodo("input");
		archivo.type = "file";
		archivo.accept = "image/*";
		archivo.addEventListener("change", () => void (async () => {
			const elegida = archivo.files?.[0];
			if (!elegida) return;
			const recorte = await recortarImagen(elegida, salida, aspecto);
			if (!recorte) return;
			const fd = new FormData();
			fd.append("imagen", recorte, `${kind}.jpg`);
			try {
				const r = await fetch(`/api/server/${kind}`, { method: "POST", body: fd });
				if (!r.ok) throw new Error(String(r.status));
				version = Date.now();
				await pintar();
			} catch (e) {
				mostrarError(t("error.internal"), textoDeError(e));
			}
		})());
		archivo.click();
	}
	async function quitarFondo() {
		try {
			const r = await fetch("/api/server/banner", { method: "DELETE" });
			if (!r.ok) throw new Error(String(r.status));
			await pintar();
		} catch (e) {
			mostrarError(t("error.internal"), textoDeError(e));
		}
	}
	function cabecera(u) {
		const c = nodo("header", "perfil__cabecera perfil__cabecera--propio");
		if (u.hasBanner) {
			c.classList.add("perfil__cabecera--fondo");
			c.style.setProperty("--perfil-fondo", `url("/api/server/img/banner/me?v=${version}")`);
		}
		const acciones = nodo("div", "perfil__fondo-acciones");
		const cambiarFondo = nodo("button", "boton boton--sutil");
		cambiarFondo.type = "button";
		cambiarFondo.append(icono("camera", 16), document.createTextNode(t("profile.change_background")));
		cambiarFondo.addEventListener("click", () => cambiarImagen("banner", 1600, 3.2));
		acciones.append(cambiarFondo);
		if (u.hasBanner) {
			const quitar = nodo("button", "boton boton--sutil", t("profile.remove_background"));
			quitar.type = "button";
			quitar.addEventListener("click", () => void quitarFondo());
			acciones.append(quitar);
		}
		c.append(acciones);
		// foto (clic = cambiarla); el degradado se tiñe con su color, como el reproductor
		const foto = nodo("button", "perfil__cambiar-foto");
		foto.type = "button";
		foto.title = t("profile.change_photo");
		foto.setAttribute("aria-label", t("profile.change_photo"));
		const av = nodo("span", "perfil__avatar perfil__avatar--grande", (u.displayName || "?").slice(0, 1).toUpperCase());
		if (u.hasAvatar) {
			const img = nodo("img");
			img.alt = "";
			img.src = `/api/server/img/avatar/me?v=${version}`;
			img.addEventListener("load", () => {
				av.replaceChildren(img);
				const col = colorDePortada(img);
				if (col) c.style.setProperty("--perfil-color", col);
			});
		}
		const camara = nodo("span", "perfil__camara");
		camara.append(icono("camera", 18));
		foto.append(av, camara);
		foto.addEventListener("click", () => cambiarImagen("avatar", 512, 1));
		// nombre y bio: se guardan al salir del campo o con Enter; Esc deshace
		const datos = nodo("div", "perfil__datos");
		const nombre = nodo("input", "perfil__nombre perfil__nombre-input");
		nombre.value = u.displayName;
		nombre.maxLength = 40;
		nombre.placeholder = t("profile.name_placeholder");
		nombre.setAttribute("aria-label", t("profile.name"));
		const bio = nodo("input", "perfil__bio perfil__bio-input");
		bio.value = u.bio ?? "";
		bio.maxLength = 160;
		bio.placeholder = t("profile.bio_placeholder");
		bio.setAttribute("aria-label", t("profile.bio"));
		const guardadoTxt = nodo("span", "perfil__guardado");
		let guardado = { nombre: u.displayName, bio: u.bio ?? "" };
		const guardar = async () => {
			if (nombre.value.trim() === guardado.nombre && bio.value === guardado.bio) return;
			try {
				await server.updateMe(nombre.value.trim(), bio.value);
				guardado = { nombre: nombre.value.trim(), bio: bio.value };
				guardadoTxt.textContent = t("profile.saved");
			} catch (e) {
				guardadoTxt.textContent = textoDeError(e);
			}
			globalThis.setTimeout(() => { guardadoTxt.textContent = ""; }, 2000);
		};
		for (const campo of [nombre, bio]) {
			campo.addEventListener("blur", () => void guardar());
			campo.addEventListener("keydown", (e) => {
				if (e.key === "Enter") campo.blur();
				else if (e.key === "Escape") {
					campo.value = campo === nombre ? guardado.nombre : guardado.bio;
					campo.blur();
				}
			});
		}
		datos.append(nombre, bio, guardadoTxt);
		c.append(foto, datos);
		const resumen = nodo("div", "perfil__resumen");
		const cifras = nodo("div", "perfil__cifras");
		for (const [n, etiqueta] of [[u.nTracks ?? 0, t("profile.tracks")], [tiempo(u.listenedMs), t("profile.listened_90")]]) {
			const cf = nodo("div", "perfil__cifra");
			cf.append(nodo("strong", "", String(n)), nodo("span", "", etiqueta));
			cifras.append(cf);
		}
		const ajustes = nodo("a", "boton boton--sutil perfil__ajustes", t("profile.server_settings"));
		ajustes.href = "#/settings";
		ajustes.addEventListener("click", () => abrirAjustes("cuenta"));
		resumen.append(cifras, ajustes);
		c.append(resumen);
		return c;
	}
	/** Lo más escuchado: un clic lo pone a sonar. */
	function masEscuchado(u) {
		const { s, cuerpo } = seccion(t("profile.top_tracks"));
		const top = u.topTracks ?? [];
		if (top.length === 0) cuerpo.append(nodo("p", "vista__empty", t("profile.top_empty")));
		const maximo = Math.max(...top.map((x) => x.ms), 1);
		top.forEach((x, i) => {
			const f = nodo("div", "perfil__pista perfil__pista--pulsable");
			const arte = nodo("span", "perfil__miniatura");
			arte.append(icono("music", 20));
			ponerPortadaDePista(arte, x.id);
			const texto = nodo("div", "social__texto");
			const barra = nodo("span", "perfil__barra");
			barra.style.setProperty("--ancho", `${Math.round(x.ms / maximo * 100)}%`);
			texto.append(nodo("strong", "", x.title), nodo("span", "social__sub", x.artist), barra);
			f.append(nodo("span", "perfil__puesto", String(i + 1)), arte, texto, nodo("span", "social__etiqueta", tiempo(x.ms)));
			f.tabIndex = 0;
			f.setAttribute("role", "button");
			const tocar = () => void player.playTrack(x.id, { kind: "single" }).catch(() => {});
			f.addEventListener("click", tocar);
			f.addEventListener("keydown", (e) => { if (e.key === "Enter") tocar(); });
			cuerpo.append(f);
		});
		return s;
	}
	async function pintar() {
		let estado;
		try {
			estado = await server.status();
		} catch (e) {
			el.replaceChildren(nodo("p", "ajustes__ayuda ajustes__ayuda--aviso", textoDeError(e)));
			return;
		}
		if (destruida) return;
		if (!estado.host || !estado.paired) {
			const intro = nodo("div", "social__intro");
			intro.append(nodo("h2", "vista__title", t("profile.title")), nodo("p", "ajustes__subtitulo", t("profile.pair_intro")));
			el.replaceChildren(intro, formularioVinculo(estado, () => void pintar()));
			return;
		}
		try {
			const u = await server.me();
			if (destruida) return;
			const principal = nodo("div", "perfil__principal");
			principal.append(masEscuchado(u));
			el.replaceChildren(cabecera(u), principal);
		} catch (e) {
			el.replaceChildren(nodo("p", "ajustes__ayuda ajustes__ayuda--aviso", textoDeError(e)));
		}
	}
	void pintar();
	return { destroy() {
		destruida = true;
		el.remove();
	} };
}
