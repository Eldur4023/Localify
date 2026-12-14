/**
* Editor de audio (curado de la biblioteca, solo escritorio), al estilo de Audacity: forma de onda
* con zoom, selección con el ratón, cortar/copiar/pegar/borrar/recortar/silenciar/dividir,
* fundidos, amplificar, normalizar, invertir, deshacer/rehacer y escucha previa.
*
* ## Modelo: lista de clips sobre el PCM, no un buffer que se copia en cada cambio
*
* El audio es una lista de clips `{ ch, ini, fin }` que apuntan a trozos de arrays Float32 (`ch`
* null = silencio). Cortar o pegar solo rehace la lista (los arrays se comparten), así que
* deshacer es guardar la lista anterior: cien pasos cuestan casi nada. Los efectos (fundidos,
* volumen...) sí crean un array nuevo, pero solo del tamaño de la selección.
*
* Al guardar se renderiza todo a WAV y el backend (editor.lux) lo recodifica al formato de la
* canción: sustituye su audio o crea una canción nueva.
*/
import { player } from "../ipc/client.js";
import { t } from "../i18n/index.js";
import { nodo } from "../ui/dom.js";
import { botonIcono, cambiarIcono } from "../ui/icons.js";
import { confirmar, pedirTexto } from "../ui/dialogo.js";

const BLOQUE = 256; // muestras por pico precalculado
const MAX_DESHACER = 100;

const largo = (clips) => clips.reduce((s, c) => s + c.fin - c.ini, 0);

/** Parte la lista en la muestra `pos`: [izquierda, derecha]. */
export function partir(clips, pos) {
	const izq = [];
	const der = [];
	let acc = 0;
	for (const c of clips) {
		const n = c.fin - c.ini;
		if (acc + n <= pos) izq.push(c);
		else if (acc >= pos) der.push(c);
		else {
			const k = pos - acc;
			izq.push({ ...c, fin: c.ini + k });
			der.push({ ...c, ini: c.ini + k });
		}
		acc += n;
	}
	return [izq, der];
}

/** [antes, [a, b), después]. */
export function tramos(clips, a, b) {
	const [x, resto] = partir(clips, a);
	const [m, y] = partir(resto, b - a);
	return [x, m, y];
}

/** Los clips como arrays contiguos (uno por canal). */
export function renderizar(clips, nc) {
	const n = largo(clips);
	const out = Array.from({ length: nc }, () => new Float32Array(n));
	let o = 0;
	for (const c of clips) {
		if (c.ch) for (let k = 0; k < nc; k++) out[k].set(c.ch[Math.min(k, c.ch.length - 1)].subarray(c.ini, c.fin), o);
		o += c.fin - c.ini;
	}
	return out;
}

/** WAV PCM 16 bits. */
function wav(canales, sr) {
	const nc = canales.length;
	const n = canales[0]?.length ?? 0;
	const buf = new ArrayBuffer(44 + n * nc * 2);
	const v = new DataView(buf);
	const txt = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
	txt(0, "RIFF"); v.setUint32(4, 36 + n * nc * 2, true); txt(8, "WAVE"); txt(12, "fmt ");
	v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
	v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
	txt(36, "data"); v.setUint32(40, n * nc * 2, true);
	const pcm = new Int16Array(buf, 44);
	for (let i = 0, j = 0; i < n; i++) for (let k = 0; k < nc; k++, j++) {
		const s = Math.max(-1, Math.min(1, canales[k][i]));
		pcm[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
	}
	return new Blob([buf], { type: "audio/wav" });
}

/** mm:ss.mmm */
function hora(muestras, sr) {
	const s = Math.max(0, muestras / sr);
	const m = Math.floor(s / 60);
	return `${m}:${(s - m * 60).toFixed(3).padStart(6, "0")}`;
}

export function mountEditorView(contenedor, ruta) {
	const id = ruta.params[0] ?? "";
	const el = nodo("section", "vista editor");
	contenedor.replaceChildren(el);

	// ── estado ──
	let ctx = null;
	let sr = 48000;
	let nc = 1;
	let clips = [];
	let sel = { a: 0, b: 0 };
	let ancla = 0;
	let spp = 1; // muestras por píxel CSS
	let pp = null; // portapapeles (clips)
	let deshacer = [];
	let rehacer = [];
	let sucio = false;
	let sonando = null; // { src, desde, t0 }
	let cabezal = -1;
	let raf = 0;
	let muerta = false;
	let meta = { title: "", artist: "" };
	const picos = new WeakMap();

	// ── interfaz ──
	const cabecera = nodo("header", "editor__cabecera");
	const titulo = nodo("h1", "editor__titulo", t("editor.title"));
	const sub = nodo("div", "editor__sub", "");
	const acciones = nodo("div", "editor__guardar");
	const bNueva = nodo("button", "boton boton--sutil", t("editor.save_new"));
	const bSobre = nodo("button", "boton", t("editor.overwrite"));
	acciones.append(bNueva, bSobre);
	const textos = nodo("div");
	textos.append(titulo, sub);
	cabecera.append(textos, acciones);

	const barra = nodo("div", "editor__herramientas");
	const grupo = (...hijos) => { const g = nodo("div", "editor__grupo"); g.append(...hijos); barra.append(g); return g; };
	const texto = (clave, fn) => { const b = nodo("button", "boton boton--sutil editor__txt", t(clave)); b.type = "button"; b.addEventListener("click", fn); return b; };
	const bPlay = botonIcono("play", t("editor.play"), () => alternar());
	grupo(bPlay, botonIcono("stop", t("editor.stop"), () => parar()));
	grupo(
		botonIcono("scissors", t("editor.cut"), () => cortar()),
		botonIcono("copy", t("editor.copy"), () => copiar()),
		botonIcono("paste", t("editor.paste"), () => pegar()),
		botonIcono("trash", t("editor.delete"), () => borrar()),
		botonIcono("trim", t("editor.trim"), () => recortar()),
		botonIcono("minus", t("editor.silence"), () => silenciar()),
		botonIcono("split", t("editor.split"), () => dividir())
	);
	grupo(botonIcono("undo", t("editor.undo"), () => paso(-1)), botonIcono("redo", t("editor.redo"), () => paso(1)));
	grupo(
		texto("editor.fade_in", () => efecto((d) => d.forEach((c) => c.forEach((_, i) => { c[i] *= i / c.length; })))),
		texto("editor.fade_out", () => efecto((d) => d.forEach((c) => c.forEach((_, i) => { c[i] *= 1 - i / c.length; })))),
		texto("editor.amplify", () => void amplificar()),
		texto("editor.normalize", () => efecto(normalizar)),
		texto("editor.reverse", () => efecto((d) => d.forEach((c) => c.reverse())))
	);
	grupo(
		botonIcono("plus", t("editor.zoom_in"), () => zoom(spp / 2)),
		botonIcono("minus", t("editor.zoom_out"), () => zoom(spp * 2)),
		texto("editor.zoom_sel", () => zoomSeleccion()),
		texto("editor.zoom_fit", () => ajustar())
	);

	const pista = nodo("div", "editor__pista");
	const regla = nodo("canvas", "editor__regla");
	const onda = nodo("canvas", "editor__onda");
	pista.append(regla, onda);
	const scroll = nodo("div", "editor__scroll");
	const relleno = nodo("div", "editor__relleno");
	scroll.append(relleno);
	const pie = nodo("footer", "editor__pie");
	const info = nodo("span", "", "");
	const estado = nodo("span", "editor__estado", t("editor.loading"));
	pie.append(info, estado);
	const ayuda = nodo("p", "editor__ayuda", t("editor.hint"));
	el.append(cabecera, barra, pista, scroll, pie, ayuda);

	const total = () => largo(clips);
	const anchoCss = () => onda.clientWidth || 800;
	const x0 = () => scroll.scrollLeft * spp;
	const sampleEn = (x) => Math.max(0, Math.min(total(), Math.round(x0() + x * spp)));

	// ── picos (min/máx por bloque) de cada array, calculados una vez ──
	function picosDe(arr) {
		let p = picos.get(arr);
		if (p) return p;
		const nb = Math.ceil(arr.length / BLOQUE);
		const min = new Float32Array(nb);
		const max = new Float32Array(nb);
		for (let b = 0; b < nb; b++) {
			let lo = 1;
			let hi = -1;
			const fin = Math.min(arr.length, (b + 1) * BLOQUE);
			for (let i = b * BLOQUE; i < fin; i++) {
				const v = arr[i];
				if (v < lo) lo = v;
				if (v > hi) hi = v;
			}
			min[b] = lo;
			max[b] = hi;
		}
		p = { min, max };
		picos.set(arr, p);
		return p;
	}

	/** min/máx del canal k entre las muestras globales [g0, g1). */
	function rango(ofs, k, g0, g1) {
		let lo = 0;
		let hi = 0;
		let i = buscar(ofs, g0);
		for (; i < clips.length && ofs[i] < g1; i++) {
			const c = clips[i];
			if (!c.ch) continue;
			const arr = c.ch[Math.min(k, c.ch.length - 1)];
			const a = c.ini + Math.max(0, g0 - ofs[i]);
			const b = c.ini + Math.min(c.fin - c.ini, g1 - ofs[i]);
			if (b - a >= BLOQUE * 2) {
				const p = picosDe(arr);
				for (let j = Math.floor(a / BLOQUE), f = Math.ceil(b / BLOQUE); j < f; j++) {
					if (p.min[j] < lo) lo = p.min[j];
					if (p.max[j] > hi) hi = p.max[j];
				}
			} else {
				for (let j = a; j < b; j++) {
					const v = arr[j];
					if (v < lo) lo = v;
					if (v > hi) hi = v;
				}
			}
		}
		return [lo, hi];
	}
	/** Índice del clip que contiene la muestra g (ofs = inicio de cada clip). */
	function buscar(ofs, g) {
		let lo = 0;
		let hi = ofs.length - 1;
		while (lo < hi) {
			const m = (lo + hi + 1) >> 1;
			if (ofs[m] <= g) lo = m;
			else hi = m - 1;
		}
		return lo;
	}
	function inicios() {
		const ofs = [];
		let acc = 0;
		for (const c of clips) { ofs.push(acc); acc += c.fin - c.ini; }
		return ofs;
	}

	// ── dibujo ──
	let pendiente = false;
	function pintar() {
		if (pendiente || muerta) return;
		pendiente = true;
		requestAnimationFrame(() => { pendiente = false; dibujar(); });
	}
	function lienzo(c) {
		const dpr = globalThis.devicePixelRatio || 1;
		const w = c.clientWidth;
		const h = c.clientHeight;
		if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
			c.width = Math.round(w * dpr);
			c.height = Math.round(h * dpr);
		}
		const g = c.getContext("2d");
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		return [g, w, h];
	}
	function dibujar() {
		const css = getComputedStyle(el);
		const acento = css.getPropertyValue("--accent").trim() || "#1ed760";
		const tenue = css.getPropertyValue("--text-subdued").trim() || "#aaa";
		const [g, w, h] = lienzo(onda);
		const inicio = x0();
		const pxDe = (s) => (s - inicio) / spp;
		// selección
		if (sel.b > sel.a) {
			g.fillStyle = "rgba(255,255,255,0.12)";
			g.fillRect(pxDe(sel.a), 0, (sel.b - sel.a) / spp, h);
		}
		// onda
		const ofs = inicios();
		const carril = h / nc;
		g.fillStyle = acento;
		for (let k = 0; k < nc; k++) {
			const medio = carril * k + carril / 2;
			for (let x = 0; x < w; x++) {
				const g0 = Math.floor(inicio + x * spp);
				if (g0 >= total()) break;
				const [lo, hi] = rango(ofs, k, g0, Math.max(g0 + 1, Math.floor(inicio + (x + 1) * spp)));
				const y1 = medio - hi * carril / 2;
				g.fillRect(x, y1, 1, Math.max(1, (hi - lo) * carril / 2));
			}
			if (k > 0) { g.fillStyle = tenue; g.fillRect(0, carril * k, w, 1); g.fillStyle = acento; }
		}
		// límites entre clips (dividir)
		g.fillStyle = tenue;
		for (let i = 1; i < ofs.length; i++) {
			const x = pxDe(ofs[i]);
			if (x >= 0 && x <= w) for (let y = 0; y < h; y += 6) g.fillRect(x, y, 1, 3);
		}
		// cursor y cabezal
		if (sel.a === sel.b) { g.fillStyle = "#fff"; g.fillRect(pxDe(sel.a), 0, 1, h); }
		if (cabezal >= 0) { g.fillStyle = "#ff5252"; g.fillRect(pxDe(cabezal), 0, 2, h); }
		dibujarRegla(inicio, tenue);
		relleno.style.width = `${Math.ceil(total() / spp)}px`;
		const s = sel.b > sel.a ? `${t("editor.selection")}: ${hora(sel.a, sr)} – ${hora(sel.b, sr)} (${hora(sel.b - sel.a, sr)})` : `${t("editor.cursor")}: ${hora(sel.a, sr)}`;
		info.textContent = `${s} · ${t("editor.length")}: ${hora(total(), sr)}`;
	}
	function dibujarRegla(inicio, color) {
		const [g, w, h] = lienzo(regla);
		const pasos = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
		const paso = pasos.find((p) => p * sr / spp >= 80) ?? 600;
		g.fillStyle = color;
		g.font = "11px sans-serif";
		const s0 = Math.floor(inicio / sr / paso) * paso;
		for (let s = s0; ; s += paso) {
			const x = (s * sr - inicio) / spp;
			if (x > w) break;
			if (x < 0) continue;
			g.fillRect(x, h - 8, 1, 8);
			const m = Math.floor(s / 60);
			const seg = s - m * 60;
			g.fillText(`${m}:${(paso < 1 ? seg.toFixed(2) : String(Math.round(seg))).padStart(paso < 1 ? 5 : 2, "0")}`, x + 3, h - 10);
		}
	}

	// ── zoom ──
	function zoom(nuevo, ancla = null) {
		const w = anchoCss();
		const max = Math.max(1, total() / w);
		const centro = ancla ?? (sel.b > sel.a ? (sel.a + sel.b) / 2 : sel.a);
		const xa = (centro - x0()) / spp;
		spp = Math.max(1, Math.min(max, nuevo));
		relleno.style.width = `${Math.ceil(total() / spp)}px`;
		scroll.scrollLeft = Math.max(0, (centro - xa * spp) / spp);
		pintar();
	}
	function ajustar() { spp = Math.max(1, total() / anchoCss()); scroll.scrollLeft = 0; pintar(); }
	function zoomSeleccion() {
		if (sel.b <= sel.a) return;
		spp = Math.max(1, (sel.b - sel.a) / anchoCss());
		relleno.style.width = `${Math.ceil(total() / spp)}px`;
		scroll.scrollLeft = sel.a / spp;
		pintar();
	}

	// ── edición ──
	function aplicar(nuevos, nuevaSel) {
		parar();
		deshacer.push({ clips, sel });
		if (deshacer.length > MAX_DESHACER) deshacer.shift();
		rehacer = [];
		clips = nuevos;
		sel = nuevaSel;
		sucio = true;
		pintar();
	}
	function paso(dir) {
		const de = dir < 0 ? deshacer : rehacer;
		const a = dir < 0 ? rehacer : deshacer;
		const e = de.pop();
		if (!e) return;
		parar();
		a.push({ clips, sel });
		clips = e.clips;
		sel = e.sel;
		sucio = true;
		pintar();
	}
	const haySel = () => sel.b > sel.a;
	function copiar() { if (haySel()) pp = tramos(clips, sel.a, sel.b)[1]; }
	function borrar() {
		if (!haySel()) return;
		const [x, , y] = tramos(clips, sel.a, sel.b);
		aplicar([...x, ...y], { a: sel.a, b: sel.a });
	}
	function cortar() { if (haySel()) { copiar(); borrar(); } }
	function pegar() {
		if (!pp) return;
		const [x, , y] = tramos(clips, sel.a, sel.b);
		aplicar([...x, ...pp, ...y], { a: sel.a, b: sel.a + largo(pp) });
	}
	function recortar() {
		if (!haySel()) return;
		const m = tramos(clips, sel.a, sel.b)[1];
		aplicar(m, { a: 0, b: largo(m) });
		ajustar();
	}
	function silenciar() {
		if (!haySel()) return;
		const [x, , y] = tramos(clips, sel.a, sel.b);
		aplicar([...x, { ch: null, ini: 0, fin: sel.b - sel.a }, ...y], sel);
	}
	function dividir() {
		let r = clips;
		for (const p of haySel() ? [sel.a, sel.b] : [sel.a]) {
			const [x, y] = partir(r, p);
			r = [...x, ...y];
		}
		if (r.length !== clips.length) aplicar(r, sel);
	}
	/** Efecto sobre la selección (o todo, si no hay): se renderiza y sustituye por un clip nuevo. */
	function efecto(fn) {
		const a = haySel() ? sel.a : 0;
		const b = haySel() ? sel.b : total();
		if (b <= a) return;
		const [x, m, y] = tramos(clips, a, b);
		const datos = renderizar(m, nc);
		fn(datos);
		aplicar([...x, { ch: datos, ini: 0, fin: b - a }, ...y], { a, b });
	}
	function normalizar(d) {
		let pico = 0;
		for (const c of d) for (const v of c) if (Math.abs(v) > pico) pico = Math.abs(v);
		if (pico <= 0) return;
		const f = 10 ** (-1 / 20) / pico; // -1 dBFS
		for (const c of d) for (let i = 0; i < c.length; i++) c[i] *= f;
	}
	async function amplificar() {
		const v = await pedirTexto({ titulo: t("editor.amplify"), etiqueta: t("editor.amplify_db"), valor: "3", aceptar: t("editor.amplify") });
		const db = Number.parseFloat(String(v ?? "").replace(",", "."));
		if (!Number.isFinite(db) || Math.abs(db) > 60) return;
		const f = 10 ** (db / 20);
		efecto((d) => d.forEach((c) => { for (let i = 0; i < c.length; i++) c[i] *= f; }));
	}

	// ── escucha ──
	function parar() {
		if (sonando) {
			sonando.src.onended = null;
			try { sonando.src.stop(); } catch { /* ya parado */ }
		}
		sonando = null;
		cabezal = -1;
		cancelAnimationFrame(raf);
		cambiarIcono(bPlay, "play");
		pintar();
	}
	function alternar() {
		if (sonando) { parar(); return; }
		if (!ctx || total() === 0) return;
		const desde = haySel() ? sel.a : (sel.a >= total() ? 0 : sel.a);
		const hasta = haySel() ? sel.b : total();
		const datos = renderizar(tramos(clips, desde, hasta)[1], nc);
		const ab = ctx.createBuffer(nc, Math.max(1, datos[0].length), sr);
		datos.forEach((c, k) => ab.copyToChannel(c, k));
		const src = ctx.createBufferSource();
		src.buffer = ab;
		src.connect(ctx.destination);
		void ctx.resume();
		void player.pause().catch(() => {}); // el reproductor de la app, callado mientras se escucha aquí
		src.start();
		sonando = { src, desde, t0: ctx.currentTime };
		src.onended = () => parar();
		cambiarIcono(bPlay, "pause");
		const mover = () => {
			if (!sonando) return;
			cabezal = sonando.desde + Math.round((ctx.currentTime - sonando.t0) * sr);
			// que el cabezal no se salga de la vista
			const x = (cabezal - x0()) / spp;
			if (x > anchoCss() - 20) scroll.scrollLeft += anchoCss() * 0.8;
			pintar();
			raf = requestAnimationFrame(mover);
		};
		raf = requestAnimationFrame(mover);
	}

	// ── ratón y teclado ──
	let arrastrando = false;
	onda.addEventListener("pointerdown", (e) => {
		const s = sampleEn(e.offsetX);
		if (e.shiftKey) sel = { a: Math.min(ancla, s), b: Math.max(ancla, s) };
		else { ancla = s; sel = { a: s, b: s }; }
		arrastrando = true;
		onda.setPointerCapture(e.pointerId);
		pintar();
	});
	onda.addEventListener("pointermove", (e) => {
		if (!arrastrando) return;
		const s = sampleEn(e.offsetX);
		sel = { a: Math.min(ancla, s), b: Math.max(ancla, s) };
		pintar();
	});
	onda.addEventListener("pointerup", () => { arrastrando = false; });
	onda.addEventListener("dblclick", (e) => {
		// doble clic: selecciona el clip (el tramo entre dos divisiones)
		const s = sampleEn(e.offsetX);
		const ofs = inicios();
		const i = buscar(ofs, s);
		if (!clips[i]) return;
		sel = { a: ofs[i], b: ofs[i] + clips[i].fin - clips[i].ini };
		pintar();
	});
	regla.addEventListener("pointerdown", (e) => { sel = { a: sampleEn(e.offsetX), b: sampleEn(e.offsetX) }; ancla = sel.a; pintar(); });
	pista.addEventListener("wheel", (e) => {
		e.preventDefault();
		if (e.ctrlKey) zoom(spp * (e.deltaY > 0 ? 1.25 : 0.8), sampleEn(e.offsetX));
		else scroll.scrollLeft += e.deltaX || e.deltaY;
	}, { passive: false });
	scroll.addEventListener("scroll", pintar);
	const alRedimensionar = new ResizeObserver(pintar);
	alRedimensionar.observe(pista);

	function alTeclear(e) {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || document.querySelector("dialog[open]")) return;
		const mod = e.ctrlKey || e.metaKey;
		const k = e.key.toLowerCase();
		const acciones = {
			" ": !mod && alternar,
			delete: borrar, backspace: borrar,
			home: !mod && (() => { sel = { a: 0, b: 0 }; scroll.scrollLeft = 0; pintar(); }),
			end: !mod && (() => { sel = { a: total(), b: total() }; scroll.scrollLeft = total() / spp; pintar(); }),
			x: mod && cortar, c: mod && copiar, v: mod && pegar, t: mod && recortar, l: mod && silenciar, i: mod && dividir,
			z: mod && (() => paso(e.shiftKey ? 1 : -1)), y: mod && (() => paso(1)),
			a: mod && (() => { sel = { a: 0, b: total() }; pintar(); }),
			"+": () => zoom(spp / 2), "=": () => zoom(spp / 2), "-": () => zoom(spp * 2)
		};
		const fn = acciones[k];
		if (!fn) return;
		e.preventDefault();
		fn();
	}
	document.addEventListener("keydown", alTeclear);

	// ── guardar ──
	async function guardar(modo) {
		if (!clips.length) return;
		let nombre = "";
		if (modo === "new") {
			nombre = await pedirTexto({ titulo: t("editor.save_new"), etiqueta: t("editor.save_new_title"), valor: `${meta.title} (edit)`, aceptar: t("editor.save_new"), maxLength: 200 });
			if (!nombre) return;
		} else if (!await confirmar(t("editor.overwrite"), t("editor.overwrite_do"), t("editor.overwrite_confirm"))) return;
		parar();
		bNueva.disabled = bSobre.disabled = true;
		estado.textContent = t("editor.saving");
		try {
			const fd = new FormData();
			fd.append("audio", wav(renderizar(clips, nc), sr), "edit.wav");
			fd.append("mode", modo);
			fd.append("title", nombre);
			const r = await fetch(`/api/editor/save/${encodeURIComponent(id)}`, { method: "POST", body: fd });
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(t(j.messageKey ?? "editor.save_failed"));
			if (modo === "overwrite") sucio = false;
			estado.textContent = modo === "new" ? t("editor.saved_new", { title: nombre }) : t("editor.saved");
		} catch (e) {
			estado.textContent = e instanceof Error ? e.message : String(e);
		} finally {
			bNueva.disabled = bSobre.disabled = false;
		}
	}
	bNueva.addEventListener("click", () => void guardar("new"));
	bSobre.addEventListener("click", () => void guardar("overwrite"));

	// ── carga ──
	bNueva.disabled = bSobre.disabled = true;
	void (async () => {
		try {
			meta = await fetch(`/api/track-meta/${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : meta));
			titulo.textContent = meta.title || t("editor.title");
			sub.textContent = meta.artist ?? "";
			const r = await fetch(`/api/editor/wav/${encodeURIComponent(id)}`);
			if (!r.ok) {
				const j = await r.json().catch(() => ({}));
				throw new Error(t(j.messageKey ?? "editor.load_failed"));
			}
			const datos = await r.arrayBuffer();
			if (muerta) return;
			ctx = new AudioContext({ sampleRate: 48000 });
			const ab = await ctx.decodeAudioData(datos);
			if (muerta) return;
			sr = ab.sampleRate;
			nc = Math.min(2, ab.numberOfChannels);
			const ch = Array.from({ length: nc }, (_, k) => ab.getChannelData(k));
			clips = [{ ch, ini: 0, fin: ab.length }];
			estado.textContent = "";
			bNueva.disabled = bSobre.disabled = false;
			ajustar();
		} catch (e) {
			estado.textContent = e instanceof Error && e.message ? e.message : t("editor.load_failed");
		}
	})();

	return {
		destroy() {
			muerta = true;
			parar();
			document.removeEventListener("keydown", alTeclear);
			alRedimensionar.disconnect();
			void ctx?.close();
			clips = [];
			deshacer = [];
			rehacer = [];
			pp = null;
		},
		/** ¿Hay cambios sin guardar? (sobrescribir los guarda; "como nueva" deja la original igual) */
		get sucio() { return sucio; }
	};
}
