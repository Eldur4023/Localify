/**
* Editor de audio (solo escritorio). Dos modos sobre la misma forma de onda:
*
* - **Sencillo** (por defecto): inicio y fin con tiradores, fundidos arrastrables en las esquinas,
*   igualar volumen, quitar silencios y tono de llamada. Nada de esto toca el audio: es un recorte
*   `rec` que se aplica al escuchar y al guardar.
* - **Avanzado**: selección con bordes arrastrables y las herramientas clásicas (cortar, pegar,
*   silenciar, dividir, efectos...). Al entrar, el recorte del modo sencillo se vuelca al audio.
*
* ## Modelo: lista de clips sobre el PCM, no un buffer que se copia en cada cambio
*
* El audio es una lista de clips `{ ch, ini, fin }` que apuntan a trozos de arrays Float32 (`ch`
* null = silencio). Cortar o pegar solo rehace la lista (los arrays se comparten), así que
* deshacer es guardar la lista anterior: cien pasos cuestan casi nada. Los efectos (fundidos,
* volumen...) sí crean un array nuevo, pero solo del tamaño de la selección.
*
* ## Escucha por trozos
*
* Se programan trozos de unos segundos por adelantado en vez de renderizar hasta el final: saltar,
* repetir en bucle o empezar en una canción de una hora es inmediato.
*
* Al guardar se renderiza todo a WAV y el backend (editor.lux) lo recodifica al formato de la
* canción: sustituye su audio (guardando el original) o crea una canción nueva.
*/
import { player } from "../ipc/client.js";
import { t } from "../i18n/index.js";
import { nodo } from "../ui/dom.js";
import { botonIcono, cambiarIcono } from "../ui/icons.js";
import { confirmar, pedirTexto } from "../ui/dialogo.js";
import { abrirMenu } from "../ui/menu.js";

const BLOQUE = 256; // muestras por pico precalculado
const MAX_DESHACER = 100;
const TROZO = 4; // segundos por trozo programado al escuchar
const AVANZADO = "localify.editor.avanzado";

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

/** Fundidos de entrada y salida de `rec` sobre `datos`, que empieza en la muestra `desde`. */
export function fundir(datos, desde, rec) {
	for (const c of datos) {
		for (let i = 0; i < c.length; i++) {
			const s = desde + i;
			if (rec.fi > 0 && s < rec.a + rec.fi) c[i] *= Math.max(0, (s - rec.a) / rec.fi);
			if (rec.fo > 0 && s > rec.b - rec.fo) c[i] *= Math.max(0, (rec.b - s) / rec.fo);
		}
	}
	return datos;
}

/** "1:23.456", "83,4" o "83.4" a segundos; null si no es un tiempo. */
export function leerTiempo(texto) {
	const m = /^\s*(?:(\d+):)?(\d+(?:[.,]\d*)?)\s*$/.exec(texto);
	return m ? Number(m[1] ?? 0) * 60 + Number(m[2].replace(",", ".")) : null;
}

/**
* Sonoridad integrada (LUFS, BS.1770 con la puerta absoluta y la relativa) a 48 kHz: lo que se oye
* de fuerte, no el pico. -Infinity si todo es silencio.
*/
export function sonoridad(canales, sr) {
	const paso = Math.round(sr * 0.1);
	const n = Math.floor((canales[0]?.length ?? 0) / paso);
	const energia = new Float64Array(n); // por tramos de 100 ms, sumando canales
	for (const c of canales) {
		let a1 = 0, a2 = 0, b1 = 0, b2 = 0;
		for (let k = 0; k < n; k++) {
			let suma = 0;
			for (let i = k * paso, f = i + paso; i < f; i++) {
				// ponderación K: realce de agudos y paso alto, coeficientes de la norma para 48 kHz
				const y = 1.53512485958697 * c[i] + a1;
				a1 = -2.69169618940638 * c[i] + 1.69065929318241 * y + a2;
				a2 = 1.19839281085285 * c[i] - 0.73248077421585 * y;
				const z = y + b1;
				b1 = -2 * y + 1.99004745483398 * z + b2;
				b2 = y - 0.99007225036621 * z;
				suma += z * z;
			}
			energia[k] += suma / paso;
		}
	}
	const bloques = [];
	for (let k = 0; k + 4 <= n; k++) bloques.push((energia[k] + energia[k + 1] + energia[k + 2] + energia[k + 3]) / 4);
	const lufs = (e) => -0.691 + 10 * Math.log10(e);
	const media = (l) => l.reduce((s, e) => s + e, 0) / l.length;
	const altos = bloques.filter((e) => e > 0 && lufs(e) > -70);
	if (!altos.length) return -Infinity;
	const puerta = lufs(media(altos)) - 10;
	return lufs(media(altos.filter((e) => lufs(e) > puerta)));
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
	const ms = Math.round(Math.max(0, muestras / sr) * 1000);
	const m = Math.floor(ms / 60000);
	return `${m}:${((ms - m * 60000) / 1000).toFixed(3).padStart(6, "0")}`;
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
	let original = []; // como se cargó, para comparar
	let sel = { a: 0, b: 0 }; // selección (modo avanzado)
	let rec = { a: 0, b: 0, fi: 0, fo: 0 }; // recorte y fundidos (modo sencillo)
	let pos = 0; // cursor: donde empieza la escucha
	let ancla = 0;
	let avanzado = globalThis.localStorage?.getItem(AVANZADO) === "1";
	let vista0 = 0; // primera muestra visible
	let spp = 1; // muestras por píxel CSS
	let pp = null; // portapapeles (clips)
	let deshacer = [];
	let rehacer = [];
	let guardado = { clips, rec }; // lo último cargado o guardado
	let bucle = false;
	let comparando = false;
	let escucha = null; // { rangos, cola: [{ src, t0, s0, n }], sig: {r, s}, t, reloj }
	let raf = 0;
	let muerta = false;
	let meta = { title: "", artist: "", hasOriginal: false };
	const picos = new WeakMap();

	// ── interfaz ──
	const boton = (clave, fn, clase = "boton boton--sutil editor__txt") => {
		const b = nodo("button", clase, t(clave));
		b.type = "button";
		b.addEventListener("click", fn);
		return b;
	};
	const grupo = (...hijos) => { const g = nodo("div", "editor__grupo"); g.append(...hijos); return g; };

	const cabecera = nodo("header", "editor__cabecera");
	const titulo = nodo("h1", "editor__titulo", t("editor.title"));
	const sub = nodo("div", "editor__sub", "");
	const textos = nodo("div");
	textos.append(titulo, sub);
	const acciones = nodo("div", "editor__guardar");
	const bRestaurar = boton("editor.restore", () => void restaurar(), "boton boton--sutil");
	const bNueva = boton("editor.save_new", () => void guardar("new"), "boton boton--sutil");
	const bSobre = boton("editor.overwrite", () => void guardar("overwrite"), "boton");
	bRestaurar.hidden = true;
	acciones.append(bRestaurar, bNueva, bSobre);
	cabecera.append(textos, acciones);

	const transporte = nodo("div", "editor__herramientas");
	const bPlay = botonIcono("play", t("editor.play"), () => alternar());
	const bBucle = botonIcono("repeat", t("editor.loop"), () => { bucle = !bucle; marcar(bBucle, bucle); });
	const bComparar = boton("editor.compare", () => {
		comparando = !comparando;
		marcar(bComparar, comparando);
		if (escucha) tocar(cabezal());
	});
	const bCorte = boton("editor.preview_cut", () => escucharCorte());
	const reloj = nodo("span", "editor__reloj", "0:00.000");
	const bAvanzado = boton("editor.advanced", () => cambiarModo(!avanzado));
	bCorte.title = t("editor.preview_cut_help");
	bComparar.title = t("editor.compare_help");
	transporte.append(
		grupo(bPlay, botonIcono("stop", t("editor.stop"), () => { parar(); pos = avanzado ? sel.a : rec.a; pintar(); }), bBucle, reloj),
		grupo(bCorte, bComparar),
		grupo(botonIcono("undo", t("editor.undo"), () => paso(-1)), botonIcono("redo", t("editor.redo"), () => paso(1))),
		grupo(
			botonIcono("zoom-out", t("editor.zoom_out"), () => zoom(spp * 2)),
			botonIcono("zoom-in", t("editor.zoom_in"), () => zoom(spp / 2)),
			boton("editor.zoom_fit", () => ajustar())
		),
		grupo(bAvanzado)
	);

	// Tiempos exactos: en el modo sencillo, inicio, fin y fundidos; en el avanzado, la selección.
	function campoTiempo(clave, alCambiar) {
		const l = nodo("label", "editor__tiempo", t(clave));
		const i = nodo("input", "ajustes__input");
		i.type = "text";
		i.spellcheck = false;
		i.addEventListener("change", () => {
			const s = leerTiempo(i.value);
			if (s !== null && clips.length) alCambiar(Math.round(s * sr));
			pintar();
		});
		i.addEventListener("keydown", (e) => { if (e.key === "Enter") i.blur(); });
		l.append(i);
		return { el: l, poner: (muestras) => { if (document.activeElement !== i) i.value = hora(muestras, sr); } };
	}
	const cIni = campoTiempo("editor.start", (s) => (avanzado ? seleccionar(s, Math.max(s, sel.b)) : ponerRec({ a: s })));
	const cFin = campoTiempo("editor.end", (s) => (avanzado ? seleccionar(Math.min(s, sel.a), s) : ponerRec({ b: s })));
	const cFi = campoTiempo("editor.fade_in", (s) => ponerRec({ fi: s }));
	const cFo = campoTiempo("editor.fade_out", (s) => ponerRec({ fo: s }));
	const simple = nodo("div", "editor__herramientas");
	simple.append(
		grupo(cFi.el, cFo.el),
		grupo(
			boton("editor.trim_silence", () => quitarSilencios()),
			boton("editor.level", () => efecto(igualar)),
			boton("editor.ringtone", () => ponerRec({ a: pos, b: pos + 30 * sr, fi: sr / 2, fo: 2 * sr }))
		)
	);
	const fundidoEntrada = () => efecto((d) => d.forEach((c) => c.forEach((_, i) => { c[i] *= i / c.length; })));
	const fundidoSalida = () => efecto((d) => d.forEach((c) => c.forEach((_, i) => { c[i] *= 1 - i / c.length; })));
	const avanzadas = nodo("div", "editor__herramientas");
	avanzadas.append(
		grupo(
			botonIcono("scissors", t("editor.cut"), () => cortar()),
			botonIcono("copy", t("editor.copy"), () => copiar()),
			botonIcono("paste", t("editor.paste"), () => pegar()),
			botonIcono("trash", t("editor.delete"), () => borrar()),
			botonIcono("trim", t("editor.trim"), () => recortar()),
			botonIcono("volume-mute", t("editor.silence"), () => silenciar()),
			botonIcono("split", t("editor.split"), () => dividir())
		),
		grupo(
			boton("editor.fade_in", fundidoEntrada),
			boton("editor.fade_out", fundidoSalida),
			boton("editor.level", () => efecto(igualar)),
			boton("editor.amplify", () => void amplificar()),
			boton("editor.normalize", () => efecto(normalizar)),
			boton("editor.reverse", () => efecto((d) => d.forEach((c) => c.reverse())))
		),
		grupo(boton("editor.zoom_sel", () => zoomSeleccion()))
	);

	const pista = nodo("div", "editor__pista");
	const mini = nodo("canvas", "editor__mini");
	const regla = nodo("canvas", "editor__regla");
	const onda = nodo("canvas", "editor__onda");
	mini.title = t("editor.minimap");
	pista.append(mini, regla, onda);
	const pie = nodo("footer", "editor__pie");
	const info = nodo("span", "", "");
	const estado = nodo("span", "editor__estado", t("editor.loading"));
	estado.setAttribute("role", "status");
	const tiempos = nodo("div", "editor__tiempos");
	tiempos.append(cIni.el, cFin.el, info);
	pie.append(tiempos, estado);
	const ayuda = nodo("p", "editor__ayuda", "");
	el.append(cabecera, transporte, simple, avanzadas, pista, pie, ayuda);

	const marcar = (b, si) => { b.classList.toggle("is-active", si); b.setAttribute("aria-pressed", String(si)); };
	function pintarModo() {
		simple.hidden = avanzado;
		avanzadas.hidden = !avanzado;
		marcar(bAvanzado, avanzado);
		ayuda.textContent = t(avanzado ? "editor.hint" : "editor.hint_simple");
	}
	marcar(bBucle, false);
	marcar(bComparar, false);
	pintarModo();

	const total = () => largo(clips);
	const anchoCss = () => onda.clientWidth || 800;
	const limitar = (s, lo = 0, hi = total()) => Math.max(lo, Math.min(hi, Math.round(s)));
	const sampleEn = (x) => limitar(vista0 + x * spp);
	const pxDe = (s) => (s - vista0) / spp;
	const haySel = () => sel.b > sel.a;
	const recNeutro = () => ({ a: 0, b: total(), fi: 0, fo: 0 });
	const hayRec = () => rec.a > 0 || rec.b < total() || rec.fi > 0 || rec.fo > 0;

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

	/**
	* El cruce por cero más cercano (±5 ms): cortar a media onda deja un chasquido.
	* Se mira el primer canal; en estéreo el otro suele ir muy cerca.
	*/
	function aCero(s) {
		if (s <= 0 || s >= total()) return s;
		const m = Math.round(sr * 0.005);
		const a = Math.max(0, s - m);
		const [d] = renderizar(tramos(clips, a, Math.min(total(), s + m))[1], 1);
		let mejor = s;
		let dist = Infinity;
		for (let i = 1; i < d.length; i++) {
			if ((d[i - 1] <= 0) !== (d[i] <= 0) && Math.abs(a + i - s) < dist) {
				dist = Math.abs(a + i - s);
				mejor = a + i;
			}
		}
		return mejor;
	}

	// ── dibujo ──
	let pendiente = false;
	function pintar() {
		if (pendiente || muerta) return;
		pendiente = true;
		requestAnimationFrame(() => { pendiente = false; if (!muerta) dibujar(); });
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
		vista0 = limitar(vista0, 0, Math.max(0, total() - anchoCss() * spp));
		const [g, w, h] = lienzo(onda);
		if (avanzado && haySel()) {
			g.fillStyle = "rgba(255,255,255,0.12)";
			g.fillRect(pxDe(sel.a), 0, (sel.b - sel.a) / spp, h);
		}
		const ofs = inicios();
		const carril = h / nc;
		g.fillStyle = acento;
		for (let k = 0; k < nc; k++) {
			const medio = carril * k + carril / 2;
			for (let x = 0; x < w; x++) {
				const g0 = Math.floor(vista0 + x * spp);
				if (g0 >= total()) break;
				const [lo, hi] = rango(ofs, k, g0, Math.max(g0 + 1, Math.floor(vista0 + (x + 1) * spp)));
				g.fillRect(x, medio - hi * carril / 2, 1, Math.max(1, (hi - lo) * carril / 2));
			}
			if (k > 0) { g.fillStyle = tenue; g.fillRect(0, carril * k, w, 1); g.fillStyle = acento; }
		}
		if (avanzado) {
			// límites entre clips (dividir)
			g.fillStyle = tenue;
			for (let i = 1; i < ofs.length; i++) {
				const x = pxDe(ofs[i]);
				if (x >= 0 && x <= w) for (let y = 0; y < h; y += 6) g.fillRect(x, y, 1, 3);
			}
			if (haySel()) { g.fillStyle = "#fff"; g.fillRect(pxDe(sel.a), 0, 1, h); g.fillRect(pxDe(sel.b), 0, 1, h); }
		} else if (clips.length) {
			dibujarRecorte(g, w, h);
		}
		g.fillStyle = "#fff";
		if (!escucha) g.fillRect(pxDe(pos), 0, 1, h);
		else { g.fillStyle = "#ff5252"; g.fillRect(pxDe(cabezal()), 0, 2, h); }
		dibujarRegla(tenue);
		dibujarMini(ofs, acento);
		cIni.poner(avanzado ? sel.a : rec.a);
		cFin.poner(avanzado ? sel.b : rec.b);
		cFi.poner(rec.fi);
		cFo.poner(rec.fo);
		reloj.textContent = hora(escucha ? cabezal() : pos, sr);
		info.textContent = `${t("editor.length")}: ${hora(avanzado ? (haySel() ? sel.b - sel.a : total()) : rec.b - rec.a, sr)}`;
	}
	/** Lo que se quita, oscurecido; los fundidos, y los tiradores de inicio, fin y fundido. */
	function dibujarRecorte(g, w, h) {
		const [xa, xb, xi, xo] = [rec.a, rec.b, rec.a + rec.fi, rec.b - rec.fo].map(pxDe);
		g.fillStyle = "rgba(0,0,0,0.6)";
		if (xa > 0) g.fillRect(0, 0, xa, h);
		if (xb < w) g.fillRect(xb, 0, w - xb, h);
		g.beginPath();
		g.moveTo(xa, 0); g.lineTo(xi, 0); g.lineTo(xa, h);
		g.moveTo(xb, 0); g.lineTo(xo, 0); g.lineTo(xb, h);
		g.fill();
		g.fillStyle = "#fff";
		for (const [x, dir] of [[xa, 1], [xb, -1]]) {
			g.fillRect(x - 1, 0, 2, h);
			g.fillRect(dir > 0 ? x : x - 10, h / 2 - 20, 10, 40);
		}
		for (const x of [xi, xo]) {
			g.beginPath();
			g.arc(x, 8, 7, 0, Math.PI * 2);
			g.fill();
		}
	}
	function dibujarRegla(color) {
		const [g, w, h] = lienzo(regla);
		const pasos = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
		const paso = pasos.find((p) => p * sr / spp >= 80) ?? 600;
		g.fillStyle = color;
		g.font = "11px sans-serif";
		const s0 = Math.floor(vista0 / sr / paso) * paso;
		for (let s = s0; ; s += paso) {
			const x = (s * sr - vista0) / spp;
			if (x > w) break;
			if (x < 0) continue;
			g.fillRect(x, h - 8, 1, 8);
			const m = Math.floor(s / 60);
			const seg = s - m * 60;
			g.fillText(`${m}:${(paso < 1 ? seg.toFixed(2) : String(Math.round(seg))).padStart(paso < 1 ? 5 : 2, "0")}`, x + 3, h - 10);
		}
	}
	/** La canción entera; su onda solo se recalcula si cambian los clips o el ancho. */
	let fondoMini = null;
	function dibujarMini(ofs, acento) {
		const [g, w, h] = lienzo(mini);
		const n = total();
		if (!n || !w) return;
		if (fondoMini?.clips !== clips || fondoMini.w !== w) {
			fondoMini = { clips, w, col: Array.from({ length: w }, (_, x) => rango(ofs, 0, Math.floor(x * n / w), Math.max(1, Math.floor((x + 1) * n / w)))) };
		}
		g.fillStyle = acento;
		g.globalAlpha = 0.5;
		fondoMini.col.forEach(([lo, hi], x) => g.fillRect(x, h / 2 - hi * h / 2, 1, Math.max(1, (hi - lo) * h / 2)));
		g.globalAlpha = 1;
		g.strokeStyle = "#fff";
		g.strokeRect(vista0 / n * w + 0.5, 0.5, Math.max(4, Math.min(w, anchoCss() * spp / n * w)) - 1, h - 1);
		g.fillStyle = escucha ? "#ff5252" : "#fff";
		g.fillRect((escucha ? cabezal() : pos) / n * w, 0, 1, h);
	}

	// ── zoom ──
	function zoom(nuevo, centro = null) {
		const c = centro ?? (avanzado && haySel() ? (sel.a + sel.b) / 2 : pos);
		const x = pxDe(c) >= 0 && pxDe(c) <= anchoCss() ? pxDe(c) : anchoCss() / 2;
		spp = Math.max(1, Math.min(Math.max(1, total() / anchoCss()), nuevo));
		vista0 = c - x * spp;
		pintar();
	}
	function ajustar() { spp = Math.max(1, total() / anchoCss()); vista0 = 0; pintar(); }
	function zoomSeleccion() {
		if (!haySel()) return;
		spp = Math.max(1, (sel.b - sel.a) / anchoCss());
		vista0 = sel.a;
		pintar();
	}

	// ── edición ──
	const foto = () => ({ clips, sel, rec, pos });
	function apuntar() {
		deshacer.push(foto());
		if (deshacer.length > MAX_DESHACER) deshacer.shift();
		rehacer = [];
	}
	/** Cambia el audio. El recorte del modo sencillo se conserva si la duración no cambia. */
	function aplicar(nuevos, nuevaSel) {
		parar();
		apuntar();
		const igual = largo(nuevos) === total();
		clips = nuevos;
		sel = nuevaSel;
		if (!igual) rec = recNeutro();
		pos = limitar(nuevaSel.a);
		pintar();
	}
	function paso(dir) {
		const e = (dir < 0 ? deshacer : rehacer).pop();
		if (!e) return;
		parar();
		(dir < 0 ? rehacer : deshacer).push(foto());
		({ clips, sel, rec, pos } = e);
		pintar();
	}
	function seleccionar(a, b) {
		sel = { a: limitar(a), b: limitar(b) };
		ancla = sel.a;
		pos = sel.a;
	}
	/** Deja `rec` coherente: dentro de la canción, con algo de audio y fundidos que caben. */
	function normalizarRec(r) {
		const min = Math.min(total(), Math.round(sr * 0.05));
		const a = limitar(r.a, 0, total() - min);
		const b = limitar(r.b, a + min);
		const fi = limitar(r.fi, 0, b - a);
		return { a, b, fi, fo: limitar(r.fo, 0, b - a - fi) };
	}
	function ponerRec(cambio) {
		if (!clips.length) return;
		parar();
		apuntar();
		rec = normalizarRec({ ...rec, ...cambio });
		pos = limitar(pos, rec.a, rec.b);
		pintar();
	}
	/** Los clips tal como quedan: con el recorte y los fundidos del modo sencillo aplicados. */
	function resultado() {
		if (avanzado || !hayRec()) return clips;
		const m = tramos(clips, rec.a, rec.b)[1];
		if (!rec.fi && !rec.fo) return m;
		return [{ ch: fundir(renderizar(m, nc), rec.a, rec), ini: 0, fin: rec.b - rec.a }];
	}
	function cambiarModo(si) {
		if (si && clips.length && hayRec()) {
			// el recorte pendiente pasa a ser el audio (se puede deshacer)
			const m = resultado();
			aplicar(m, { a: 0, b: 0 });
			ajustar();
		}
		parar();
		avanzado = si;
		globalThis.localStorage?.setItem(AVANZADO, si ? "1" : "0");
		if (!si) rec = recNeutro();
		pintarModo();
		pintar();
	}
	function copiar() { if (haySel()) pp = tramos(clips, sel.a, sel.b)[1]; }
	function borrar() {
		if (!haySel()) return;
		const [x, , y] = tramos(clips, sel.a, sel.b);
		aplicar([...x, ...y], { a: sel.a, b: sel.a });
	}
	function cortar() { if (haySel()) { copiar(); borrar(); } }
	function pegar() {
		if (!pp) return;
		const a = haySel() ? sel.a : pos;
		const [x, , y] = tramos(clips, a, haySel() ? sel.b : pos);
		aplicar([...x, ...pp, ...y], { a, b: a + largo(pp) });
	}
	function recortar() {
		if (!haySel()) return;
		const m = tramos(clips, sel.a, sel.b)[1];
		aplicar(m, { a: 0, b: 0 });
		ajustar();
	}
	function silenciar() {
		if (!haySel()) return;
		const [x, , y] = tramos(clips, sel.a, sel.b);
		aplicar([...x, { ch: null, ini: 0, fin: sel.b - sel.a }, ...y], sel);
	}
	function dividir() {
		let r = clips;
		for (const p of haySel() ? [sel.a, sel.b] : [pos]) {
			const [x, y] = partir(r, p);
			r = [...x, ...y];
		}
		if (r.length !== clips.length) aplicar(r, sel);
	}
	/** Efecto sobre la selección (o todo, si no hay): se renderiza y sustituye por un clip nuevo. */
	function efecto(fn) {
		const conSel = avanzado && haySel();
		const a = conSel ? sel.a : 0;
		const b = conSel ? sel.b : total();
		if (b <= a) return;
		const [x, m, y] = tramos(clips, a, b);
		const datos = renderizar(m, nc);
		const antes = pos;
		fn(datos);
		aplicar([...x, { ch: datos, ini: 0, fin: b - a }, ...y], sel);
		pos = antes;
	}
	const ganar = (d, f) => { for (const c of d) for (let i = 0; i < c.length; i++) c[i] *= f; };
	function picoDe(d) {
		let pico = 0;
		for (const c of d) for (const v of c) if (Math.abs(v) > pico) pico = Math.abs(v);
		return pico;
	}
	const TOPE = 10 ** (-1 / 20); // -1 dBFS
	function normalizar(d) {
		const pico = picoDe(d);
		if (pico > 0) ganar(d, TOPE / pico);
	}
	/** A la sonoridad de referencia del streaming (-14 LUFS), sin saturar. */
	function igualar(d) {
		const l = sonoridad(d, sr);
		if (Number.isFinite(l)) ganar(d, Math.min(10 ** ((-14 - l) / 20), TOPE / picoDe(d)));
	}
	async function amplificar() {
		const v = await pedirTexto({ titulo: t("editor.amplify"), etiqueta: t("editor.amplify_db"), valor: "3", aceptar: t("editor.amplify") });
		const db = Number.parseFloat(String(v ?? "").replace(",", "."));
		if (!Number.isFinite(db) || Math.abs(db) > 60) return;
		efecto((d) => ganar(d, 10 ** (db / 20)));
	}
	/** Mueve inicio y fin a donde de verdad empieza y acaba el sonido (-50 dBFS). */
	function quitarSilencios() {
		const umbral = 10 ** (-50 / 20);
		const d = renderizar(clips, nc);
		const n = total();
		const suena = (i) => d.some((c) => Math.abs(c[i]) > umbral);
		let a = 0;
		while (a < n && !suena(a)) a++;
		if (a >= n) return;
		let b = n;
		while (b > a && !suena(b - 1)) b--;
		ponerRec({ a, b });
	}

	// ── escucha ──
	/** Lo que suena: la selección o el recorte si los hay; si no, todo. */
	function rangoActivo() {
		if (avanzado) return haySel() ? [sel.a, sel.b] : [0, total()];
		return [rec.a, rec.b];
	}
	/** Muestra que se está oyendo. */
	function cabezal() {
		if (!escucha) return pos;
		const ahora = ctx.currentTime;
		const { cola } = escucha;
		while (cola.length > 1 && cola[1].t0 <= ahora) cola.shift();
		const c = cola[0];
		return c ? c.s0 + Math.max(0, Math.min(c.n, Math.round((ahora - c.t0) * sr))) : pos;
	}
	function parar() {
		if (escucha) {
			clearInterval(escucha.reloj);
			for (const c of escucha.fuentes) { try { c.stop(); } catch { /* ya parada */ } }
		}
		escucha = null;
		cancelAnimationFrame(raf);
		cambiarIcono(bPlay, "play");
		pintar();
	}
	/** Pausa: el cursor se queda donde iba. */
	function pausar() {
		pos = limitar(cabezal());
		parar();
	}
	function alternar() {
		if (escucha) pausar();
		else tocar(pos);
	}
	function tocar(desde) {
		if (!clips.length) return;
		const r = comparando ? [0, largo(original)] : rangoActivo();
		escuchar([r], desde >= r[0] && desde < r[1] - sr * 0.02 ? desde : r[0], true);
	}
	/** Avanzado: cómo quedaría si se borra la selección. Sencillo: el principio y el final. */
	function escucharCorte() {
		if (!clips.length) return;
		const s = 2 * sr;
		const rangos = avanzado
			? [[Math.max(0, sel.a - s), sel.a], [sel.b, Math.min(total(), sel.b + s)]]
			: [[rec.a, Math.min(rec.b, rec.a + s)], [Math.max(rec.a, rec.b - s), rec.b]];
		const vale = rangos.filter(([a, b]) => b > a);
		if (vale.length) escuchar(vale, vale[0][0], false);
	}
	function escuchar(rangos, desde, repetir) {
		parar();
		void ctx.resume();
		void player.pause().catch(() => {}); // el reproductor de la app, callado mientras se escucha aquí
		escucha = { rangos, r: 0, s: desde, t: ctx.currentTime + 0.05, repetir, cola: [], fuentes: new Set(), reloj: 0 };
		programar();
		escucha.reloj = setInterval(programar, 500);
		cambiarIcono(bPlay, "pause");
		const mover = () => {
			if (!escucha) return;
			const x = pxDe(cabezal());
			if (!arrastre && (x > anchoCss() - 20 || x < 0)) vista0 = cabezal() - anchoCss() * spp * 0.1;
			pintar();
			raf = requestAnimationFrame(mover);
		};
		raf = requestAnimationFrame(mover);
	}
	/** Mantiene programados los próximos segundos; al acabarse los rangos, repite o termina. */
	function programar() {
		const e = escucha;
		if (!e) return;
		while (e.t < ctx.currentTime + TROZO * 1.5) {
			if (e.s >= e.rangos[e.r][1]) {
				if (e.r + 1 < e.rangos.length) e.r++;
				else {
					if (!e.repetir || !bucle) {
						if (ctx.currentTime >= e.t) { pos = limitar(e.rangos[0][0]); parar(); }
						return;
					}
					e.r = 0;
				}
				e.s = e.rangos[e.r][0];
			}
			const fin = Math.min(e.rangos[e.r][1], e.s + TROZO * sr);
			const datos = renderizar(tramos(comparando ? original : clips, e.s, fin)[1], nc);
			if (!comparando && !avanzado) fundir(datos, e.s, rec);
			const n = fin - e.s;
			const ab = ctx.createBuffer(nc, n, sr);
			datos.forEach((c, k) => ab.copyToChannel(c, k));
			const src = ctx.createBufferSource();
			src.buffer = ab;
			src.connect(ctx.destination);
			src.start(e.t);
			src.onended = () => { e.fuentes.delete(src); if (escucha === e) programar(); };
			e.fuentes.add(src);
			e.cola.push({ t0: e.t, s0: e.s, n });
			e.t += n / sr;
			e.s = fin;
		}
	}

	// ── ratón ──
	// `arrastre`: { que: "a" | "b" | "fi" | "fo" | "sel" | "clic", x0, x, movido }
	let arrastre = null;
	/** Qué hay bajo el puntero que se pueda arrastrar. */
	function tirador(x, y) {
		const cerca = (s, m = 8) => Math.abs(pxDe(s) - x) <= m;
		if (avanzado) return haySel() ? (cerca(sel.a) ? "a" : cerca(sel.b) ? "b" : null) : null;
		if (y < 20) {
			if (cerca(rec.a + rec.fi, 10)) return "fi";
			if (cerca(rec.b - rec.fo, 10)) return "fo";
		}
		return cerca(rec.a, 10) ? "a" : cerca(rec.b, 10) ? "b" : null;
	}
	function mover() {
		const s = sampleEn(arrastre.x);
		const { que } = arrastre;
		if (avanzado) {
			sel = { a: Math.min(ancla, s), b: Math.max(ancla, s) };
			pos = sel.a;
		} else if (que === "a") rec = normalizarRec({ ...rec, a: Math.min(s, rec.b - sr * 0.05) });
		else if (que === "b") rec = normalizarRec({ ...rec, b: s });
		else if (que === "fi") rec = normalizarRec({ ...rec, fi: Math.min(s - rec.a, rec.b - rec.a - rec.fo) });
		else if (que === "fo") rec = normalizarRec({ ...rec, fo: rec.b - s });
		else pos = s;
		pintar();
	}
	onda.addEventListener("pointerdown", (e) => {
		if (e.button !== 0 || !clips.length) return;
		const que = tirador(e.offsetX, e.offsetY);
		arrastre = { que: que ?? (avanzado ? "sel" : "clic"), x0: e.offsetX, x: e.offsetX, movido: false, antes: foto(), sonaba: Boolean(escucha) };
		if (avanzado) {
			// un borde de la selección se arrastra desde el otro; Mayús extiende
			if (que) ancla = que === "a" ? sel.b : sel.a;
			else if (e.shiftKey) { ancla = haySel() ? ancla : pos; arrastre.movido = true; mover(); } else ancla = sampleEn(e.offsetX);
		}
		onda.setPointerCapture(e.pointerId);
		// fuera de los lados, la vista sigue al puntero
		arrastre.reloj = setInterval(() => {
			if (!arrastre?.movido) return;
			const w = anchoCss();
			const fuera = arrastre.x < 0 ? arrastre.x : arrastre.x > w ? arrastre.x - w : 0;
			if (!fuera) return;
			vista0 = limitar(vista0 + Math.max(-60, Math.min(60, fuera)) * spp, 0, Math.max(0, total() - w * spp));
			mover();
		}, 40);
	});
	onda.addEventListener("pointermove", (e) => {
		if (!arrastre) {
			onda.style.cursor = tirador(e.offsetX, e.offsetY) ? "ew-resize" : "text";
			return;
		}
		arrastre.x = e.offsetX;
		// un clic con la mano temblona no es una selección
		if (!arrastre.movido && Math.abs(arrastre.x - arrastre.x0) < 4) return;
		if (!arrastre.movido && arrastre.que !== "clic") parar();
		arrastre.movido = true;
		mover();
	});
	function soltar() {
		if (!arrastre) return;
		const { que, movido, antes, sonaba, x } = arrastre;
		clearInterval(arrastre.reloj);
		arrastre = null;
		if (!movido || que === "clic") {
			if (que !== "clic" && que !== "sel") return; // clic en un tirador, sin moverlo
			const s = sampleEn(x);
			if (avanzado) sel = { a: s, b: s };
			pos = s;
			if (sonaba) tocar(s); // clic mientras suena: salta ahí
		} else if (avanzado) {
			sel = { a: aCero(sel.a), b: aCero(sel.b) };
			pos = sel.a;
		} else {
			const nuevo = normalizarRec({ ...rec, a: que === "a" ? aCero(rec.a) : rec.a, b: que === "b" ? aCero(rec.b) : rec.b });
			// todo el arrastre es un solo paso de deshacer
			rec = antes.rec;
			apuntar();
			rec = nuevo;
			pos = limitar(pos, rec.a, rec.b);
		}
		pintar();
	}
	onda.addEventListener("pointerup", soltar);
	onda.addEventListener("pointercancel", soltar);
	onda.addEventListener("dblclick", (e) => {
		if (!avanzado) return;
		// doble clic: selecciona el clip (el tramo entre dos divisiones)
		const ofs = inicios();
		const i = buscar(ofs, sampleEn(e.offsetX));
		if (!clips[i]) return;
		seleccionar(ofs[i], ofs[i] + clips[i].fin - clips[i].ini);
		pintar();
	});
	onda.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		if (!clips.length) return;
		const s = sampleEn(e.offsetX);
		const op = (clave, icono, ejecutar, extra = {}) => ({ clave, etiqueta: t(`editor.${clave}`), icono, ejecutar, ...extra });
		if (!avanzado) {
			abrirMenu(e.clientX, e.clientY, [
				op("start_here", "chevron-right", () => ponerRec({ a: s })),
				op("end_here", "chevron-left", () => ponerRec({ b: s })),
				op("ringtone", "clock", () => ponerRec({ a: s, b: s + 30 * sr, fi: sr / 2, fo: 2 * sr }))
			]);
			return;
		}
		// fuera de la selección, el menú actúa donde se ha pulsado
		if (!haySel() || s < sel.a || s > sel.b) seleccionar(s, s);
		pintar();
		const pegarOp = pp ? [op("paste", "paste", pegar)] : [];
		abrirMenu(e.clientX, e.clientY, haySel() ? [
			op("cut", "scissors", cortar), op("copy", "copy", copiar), ...pegarOp, op("delete", "trash", borrar),
			op("trim", "trim", recortar, { separar: true }), op("silence", "volume-mute", silenciar),
			op("fade_in", "wave", fundidoEntrada, { separar: true }), op("fade_out", "wave", fundidoSalida)
		] : [...pegarOp, op("split", "split", dividir)]);
	});
	regla.addEventListener("pointerdown", (e) => {
		if (!clips.length) return;
		const s = sampleEn(e.offsetX);
		const sonaba = Boolean(escucha);
		if (avanzado) seleccionar(s, s);
		pos = s;
		if (sonaba) tocar(s);
		pintar();
	});
	// el minimapa hace de barra de desplazamiento
	function irMini(e) {
		vista0 = limitar(e.offsetX / (mini.clientWidth || 1) * total() - anchoCss() * spp / 2);
		pintar();
	}
	mini.addEventListener("pointerdown", (e) => { mini.setPointerCapture(e.pointerId); irMini(e); });
	mini.addEventListener("pointermove", (e) => { if (e.buttons & 1) irMini(e); });
	pista.addEventListener("wheel", (e) => {
		e.preventDefault();
		if (e.ctrlKey) zoom(spp * (e.deltaY > 0 ? 1.25 : 0.8), sampleEn(e.offsetX));
		else { vista0 += (e.deltaX || e.deltaY) * spp; pintar(); }
	}, { passive: false });
	const alRedimensionar = new ResizeObserver(() => {
		// "Ajustar" sigue ajustado al cambiar el tamaño de la ventana
		if (clips.length) spp = Math.max(1, Math.min(spp, total() / anchoCss()));
		pintar();
	});
	alRedimensionar.observe(pista);

	// ── teclado ──
	function alTeclear(e) {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || document.querySelector("dialog[open]")) return;
		const mod = e.ctrlKey || e.metaKey;
		const k = e.key.toLowerCase();
		const ir = (s) => { parar(); if (avanzado) sel = { a: s, b: s }; pos = s; if (pxDe(s) < 0 || pxDe(s) > anchoCss()) vista0 = s - anchoCss() * spp / 2; pintar(); };
		const [a, b] = clips.length ? rangoActivo() : [0, 0];
		const comunes = {
			" ": !mod && alternar,
			home: !mod && (() => ir(avanzado ? 0 : a)),
			end: !mod && (() => ir(avanzado ? total() : b)),
			arrowleft: !mod && (() => ir(limitar(pos - sr * (e.shiftKey ? 1 : 0.1)))),
			arrowright: !mod && (() => ir(limitar(pos + sr * (e.shiftKey ? 1 : 0.1)))),
			z: mod && (() => paso(e.shiftKey ? 1 : -1)), y: mod && (() => paso(1)),
			"+": () => zoom(spp / 2), "=": () => zoom(spp / 2), "-": () => zoom(spp * 2)
		};
		const delModo = avanzado ? {
			delete: borrar, backspace: borrar,
			x: mod && cortar, c: mod && copiar, v: mod && pegar, t: mod && recortar, l: mod && silenciar, i: mod && dividir,
			a: mod && (() => { seleccionar(0, total()); pintar(); })
		} : {
			i: !mod && (() => ponerRec({ a: pos })), o: !mod && (() => ponerRec({ b: pos }))
		};
		const fn = comunes[k] || delModo[k];
		if (!fn) return;
		e.preventDefault();
		// sin esto, Espacio pondría además en marcha el reproductor de la app
		e.stopPropagation();
		fn();
	}
	document.addEventListener("keydown", alTeclear);

	// ── guardar ──
	const bloquear = (si) => { bNueva.disabled = bSobre.disabled = bRestaurar.disabled = si; };
	async function enviar(url, cuerpo, error) {
		const r = await fetch(url, { method: "POST", body: cuerpo });
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(t(j.messageKey ?? error));
		return j;
	}
	async function guardar(modo) {
		if (!clips.length) return;
		let nombre = "";
		if (modo === "new") {
			nombre = await pedirTexto({ titulo: t("editor.save_new"), etiqueta: t("editor.save_new_title"), valor: `${meta.title} (edit)`, aceptar: t("editor.save_new"), maxLength: 200 });
			if (!nombre) return;
		} else if (!await confirmar(t("editor.overwrite"), t("editor.overwrite_do"), t("editor.overwrite_confirm"), false)) return;
		parar();
		bloquear(true);
		estado.textContent = t("editor.saving");
		const enviado = foto();
		try {
			const fd = new FormData();
			fd.append("audio", wav(renderizar(resultado(), nc), sr), "edit.wav");
			fd.append("mode", modo);
			fd.append("title", nombre);
			const j = await enviar(`/api/editor/save/${encodeURIComponent(id)}`, fd, "editor.save_failed");
			// lo que se haya tocado mientras se guardaba sigue pendiente
			guardado = enviado;
			if (modo === "overwrite") bRestaurar.hidden = false;
			estado.textContent = modo === "new" ? t("editor.saved_new", { title: j.title ?? nombre }) : t("editor.saved");
		} catch (e) {
			estado.textContent = e instanceof Error ? e.message : String(e);
		} finally {
			bloquear(false);
		}
	}
	async function restaurar() {
		if (!await confirmar(t("editor.restore"), t("editor.restore_do"), t("editor.restore_confirm"))) return;
		parar();
		bloquear(true);
		try {
			await enviar(`/api/editor/restore/${encodeURIComponent(id)}`, null, "editor.restore_failed");
			await cargar();
			if (!muerta && clips.length) estado.textContent = t("editor.restored");
		} catch (e) {
			estado.textContent = e instanceof Error ? e.message : String(e);
			bloquear(false);
		}
	}

	// ── carga ──
	async function cargar() {
		bloquear(true);
		estado.textContent = t("editor.loading");
		try {
			meta = await fetch(`/api/editor/info/${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : meta));
			titulo.textContent = meta.title || t("editor.title");
			sub.textContent = meta.artist ?? "";
			bRestaurar.hidden = !meta.hasOriginal;
			const r = await fetch(`/api/editor/wav/${encodeURIComponent(id)}`);
			if (!r.ok) {
				const j = await r.json().catch(() => ({}));
				throw new Error(t(j.messageKey ?? "editor.load_failed"));
			}
			const datos = await r.arrayBuffer();
			if (muerta) return;
			ctx ??= new AudioContext({ sampleRate: 48000 });
			const ab = await ctx.decodeAudioData(datos);
			if (muerta) return;
			sr = ab.sampleRate;
			nc = Math.min(2, ab.numberOfChannels);
			const ch = Array.from({ length: nc }, (_, k) => ab.getChannelData(k));
			clips = original = [{ ch, ini: 0, fin: ab.length }];
			sel = { a: 0, b: 0 };
			rec = recNeutro();
			pos = 0;
			deshacer = [];
			rehacer = [];
			guardado = foto();
			estado.textContent = "";
			bloquear(false);
			ajustar();
		} catch (e) {
			estado.textContent = e instanceof Error && e.message ? e.message : t("editor.load_failed");
		}
	}
	bloquear(true);
	void cargar();

	return {
		destroy() {
			muerta = true;
			parar();
			clearInterval(arrastre?.reloj);
			document.removeEventListener("keydown", alTeclear);
			alRedimensionar.disconnect();
			void ctx?.close();
			clips = original = [];
			deshacer = [];
			rehacer = [];
			pp = null;
		},
		/** ¿Hay cambios sin guardar? El router pregunta antes de salir. */
		get sucio() { return clips !== guardado.clips || JSON.stringify(rec) !== JSON.stringify(guardado.rec); }
	};
}
