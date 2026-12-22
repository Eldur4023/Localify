// La interfaz en un navegador sin ventana (CDP): editor, descargas, papelera, temporizador e idiomas.
// Todo en un directorio temporal y sin sonido.
//
//     node tests/ui.mjs [build/app-headless]        (CHROME=/ruta/al/chromium si no lo encuentra)
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const raiz = new URL("..", import.meta.url).pathname;
const bin = process.argv[2] ?? join(raiz, "build/app-headless");
const chrome = process.env.CHROME ?? globSync(join(homedir(), ".cache/ms-playwright/chromium_headless_shell-*/*/*headless*shell")).at(-1)
	?? ["/usr/bin/chromium", "/usr/bin/google-chrome"].find(existsSync);
if (!chrome) { console.error("no hay chromium: usa CHROME=/ruta"); process.exit(2); }

const tmp = mkdtempSync(join(tmpdir(), "localify-ui-"));
const procesos = [];
let fallos = 0;
const check = (bien, msg) => { console.log(`  ${bien ? "ok   " : "FALLO"} ${msg}`); if (!bien) fallos++; };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
function lanzar(cmd, args, patron, env = {}) {
	const p = spawn(cmd, args, { env: { ...process.env, ...env } });
	procesos.push(p);
	return new Promise((si, no) => {
		let log = "";
		const leer = (d) => { log += d; const m = patron.exec(log); if (m) si(m[1]); };
		p.stdout.on("data", leer);
		p.stderr.on("data", leer);
		p.on("exit", () => no(new Error(`${cmd} terminó:\n${log}`)));
		setTimeout(() => no(new Error(`${cmd} no arrancó:\n${log}`)), 20000).unref();
	});
}
async function servidor() {
	const puerto = await lanzar(bin, [join(tmp, "app")], /^port (\d+)/m, { HOME: tmp, LUX_AUDIO_NULL: "1" });
	for (let i = 0; i < 100; i++) {
		if ((await fetch(`http://127.0.0.1:${puerto}/api/ready`).catch(() => ({}))).ok) return puerto;
		await dormir(100);
	}
	throw new Error("el servidor nunca estuvo listo");
}

async function main() {
	cpSync(join(raiz, "app"), join(tmp, "app"), { recursive: true, filter: (o) => o !== join(raiz, "app/data") });
	await servidor(); // crea la base de datos
	procesos[0].removeAllListeners("exit");
	await new Promise((r) => { procesos[0].on("exit", r); procesos[0].kill(); });
	const db = new DatabaseSync(join(tmp, "app/data/localify.db"));
	const lib = join(tmp, "lib");
	mkdirSync(join(lib, "audio/T0"), { recursive: true });
	db.prepare("insert into settings(key, value) values('library_path', ?)").run(lib);
	for (let i = 0; i < 4; i++) {
		const id = `T000000000${i}`;
		// 1 s de silencio, 8 s de tono y 1 s de silencio
		execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `aevalsrc=0.2*sin(2*PI*${300 + i * 100}*t)*between(t\\,1\\,9):s=48000:d=10`, "-ac", "2", join(lib, `audio/T0/${id}.wav`)]);
		db.prepare("insert into tracks(id, title, title_norm, duration_ms, artist_display, artist_norm) values(?,?,?,10000,'Art','art')").run(id, `Song ${i}`, `song ${i}`);
		db.prepare("insert into audio_files(track_id, rel_path, format) values(?,?,'wav')").run(id, `audio/T0/${id}.wav`);
	}
	db.close();
	const base = `http://127.0.0.1:${await servidor()}`;
	const ws = await lanzar(chrome, ["--headless", "--no-sandbox", "--disable-gpu", "--mute-audio", "--lang=en-US", "--accept-lang=en-US", "--window-size=1280,800",
		"--autoplay-policy=no-user-gesture-required", `--user-data-dir=${tmp}/chrome`, "--remote-debugging-port=0", "about:blank"], /ws:\/\/[^/]+:(\d+)/, { LANGUAGE: "en_US", LC_ALL: "en_US.UTF-8" });
	const pagina = (await (await fetch(`http://127.0.0.1:${ws}/json`)).json()).find((p) => p.type === "page");
	const s = new WebSocket(pagina.webSocketDebuggerUrl);
	await new Promise((r) => { s.onopen = r; });
	let n = 0;
	const espera = new Map();
	const errores = [];
	s.onmessage = ({ data }) => {
		const m = JSON.parse(data);
		if (m.id) { espera.get(m.id)?.(m); return; }
		if (m.method === "Runtime.exceptionThrown") errores.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
		if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errores.push(JSON.stringify(m.params.args.map((a) => a.value ?? a.description)));
	};
	const cdp = (method, params = {}) => new Promise((r) => { espera.set(++n, r); s.send(JSON.stringify({ id: n, method, params })); });
	const js = async (expression) => {
		const r = (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result;
		if (r.exceptionDetails) throw new Error(`${expression}\n${r.exceptionDetails.exception?.description}`);
		return r.result.value;
	};
	const hasta = async (expr, msg, seg = 8) => {
		for (let i = 0; i < seg * 20; i++) { if (await js(expr)) { check(true, msg); return true; } await dormir(50); }
		check(false, msg);
		return false;
	};
	const raton = (type, x, y, extra = {}) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
	const tecla = async (key, code, extra = {}) => { for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key, code, ...extra }); };
	const arrastrar = async (x0, y0, x1, y1) => {
		await raton("mousePressed", x0, y0);
		for (let i = 1; i <= 5; i++) await raton("mouseMoved", x0 + (x1 - x0) * i / 5, y0 + (y1 - y0) * i / 5);
		await raton("mouseReleased", x1, y1);
		await dormir(80);
	};
	const pulsar = (texto, dentro = "body") => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(dentro)} + " button, " + ${JSON.stringify(dentro)} + " [role=menuitem]")].find((b) => b.offsetParent && [b.textContent.trim(), b.title, b.getAttribute("aria-label")].includes(${JSON.stringify(texto)})); if (!b) throw new Error("no hay botón " + ${JSON.stringify(texto)}); b.click(); })()`);
	const campo = (i) => js(`document.querySelectorAll(".editor__tiempo input")[${i}].value`); // 0-1 fundidos, 2 inicio, 3 fin
	const reloj = () => js(`document.querySelector(".editor__reloj").textContent`);
	const seg = (x) => { const [m, r] = x.split(":"); return m * 60 + Number(r); };
	const invocar = (cmd, args = {}) => js(`fetch("/api/invoke", { method: "POST", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ cmd, args: JSON.stringify(args) }))} }).then((r) => r.text()).then((x) => x ? JSON.parse(x) : null)`);

	await cdp("Runtime.enable");
	await cdp("Page.enable");
	await cdp("Page.navigate", { url: base });
	await hasta(`document.querySelector(".pb__right button") !== null`, "la aplicación arranca", 15);
	check(await js("document.documentElement.lang") === "en", "inglés por defecto");

	console.log("editor: modo sencillo");
	await js(`location.hash = "#/editor/T0000000000"`);
	await hasta(`document.querySelector(".editor__titulo")?.textContent === "Song 0" && !document.querySelector(".editor__guardar .boton:last-child").disabled`, "carga la canción", 15);
	const caja = await js(`(() => { const r = document.querySelector(".editor__onda").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
	check(caja.w > 400 && caja.h > 80, `la onda se ve (${caja.w}×${caja.h})`);
	const X = (s) => caja.x + caja.w * s / 10;
	const Y = caja.y + caja.h * 0.7;
	await arrastrar(X(0) + 2, Y, X(2), Y);
	check(Math.abs(seg(await campo(2)) - 2) < 0.05, `arrastrar el inicio (${await campo(2)})`);
	await arrastrar(X(10) - 2, Y, X(7), Y);
	check(Math.abs(seg(await campo(3)) - 7) < 0.05, `arrastrar el fin (${await campo(3)})`);
	await arrastrar(X(2), caja.y + 8, X(3), caja.y + 8);
	check(Math.abs(seg(await campo(0)) - 1) < 0.05, `arrastrar el fundido (${await campo(0)})`);
	await tecla("z", "KeyZ", { modifiers: 2 });
	await dormir(80);
	check(seg(await campo(0)) === 0, "deshacer quita el fundido de una vez");
	await tecla(" ", "Space");
	await dormir(900);
	const t1 = seg(await reloj());
	check(t1 > 2.3 && t1 < 4, `Espacio escucha desde el inicio (${t1})`);
	check((await invocar("player_get_state")).status !== "playing", "Espacio no pone en marcha el reproductor");
	await tecla(" ", "Space");
	await dormir(80);
	const t2 = seg(await reloj());
	await dormir(300);
	check(t2 >= t1 && seg(await reloj()) === t2, "pausa y se queda donde iba");
	await raton("mousePressed", X(5), Y); await raton("mouseReleased", X(5), Y);
	await dormir(80);
	check(Math.abs(seg(await reloj()) - 5) < 0.05, "un clic mueve el cursor");
	await pulsar("Trim silence", ".editor");
	await dormir(150);
	check(Math.abs(seg(await campo(2)) - 1) < 0.02 && Math.abs(seg(await campo(3)) - 9) < 0.02, `quitar silencios (${await campo(2)} a ${await campo(3)})`);

	console.log("editor: salir sin guardar");
	await js(`location.hash = "#/downloads"`);
	await hasta(`document.querySelector("dialog[open]")?.textContent.includes("Leave without saving?")`, "pregunta antes de salir");
	await pulsar("Cancel", "dialog");
	await dormir(200);
	check(await js(`location.hash === "#/editor/T0000000000" && document.querySelector(".editor") !== null`), "cancelar deja el editor");
	check(Math.abs(seg(await campo(2)) - 1) < 0.02, "y los cambios");

	console.log("editor: guardar y restaurar");
	const duracion = () => {
		const db2 = new DatabaseSync(join(tmp, "app/data/localify.db"));
		const { rel_path } = db2.prepare("select rel_path from audio_files where track_id = 'T0000000000'").get();
		db2.close();
		return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(lib, rel_path)]));
	};
	await pulsar("Overwrite song", ".editor");
	await pulsar("Overwrite", "dialog");
	await hasta(`document.querySelector(".editor__estado").textContent === "Saved."`, "sobrescribe", 20);
	check(Math.abs(duracion() - 8) < 0.1, `el fichero dura lo recortado (${duracion()})`);
	await pulsar("Restore original", ".editor");
	await pulsar("Restore", "dialog");
	await hasta(`document.querySelector(".editor__estado").textContent === "Original restored."`, "restaura", 20);
	check(Math.abs(duracion() - 10) < 0.1, `el fichero vuelve a durar 10 s (${duracion()})`);

	console.log("editor: modo avanzado");
	await pulsar("Advanced", ".editor");
	await arrastrar(X(3), Y, X(5), Y);
	await arrastrar(X(5), Y, X(6), Y);
	check(Math.abs(seg(await campo(2)) - 3) < 0.05 && Math.abs(seg(await campo(3)) - 6) < 0.05, `seleccionar y ajustar el borde (${await campo(2)} a ${await campo(3)})`);
	await pulsar("Preview cut", ".editor");
	await dormir(300);
	check(seg(await reloj()) > 1 && seg(await reloj()) < 2, "escuchar el corte empieza 2 s antes");
	await tecla("Delete", "Delete");
	await dormir(150);
	check((await js(`document.querySelector(".editor__pie").textContent`)).includes("0:07.0"), "borrar la selección");
	await raton("mousePressed", X(2), Y, { button: "right", buttons: 2 }); await raton("mouseReleased", X(2), Y, { button: "right" });
	await hasta(`[...document.querySelectorAll("[role=menuitem]")].some((b) => b.textContent.includes("Split at cursor"))`, "menú contextual");
	await tecla("Escape", "Escape");
	await js(`location.hash = "#/downloads"`);
	await hasta(`document.querySelector("dialog[open]") !== null`, "vuelve a preguntar");
	await pulsar("Leave", "dialog");
	await hasta(`document.querySelector(".descargas") !== null`, "sale a Descargas");
	check(await js(`document.querySelector(".descargas").textContent.includes("Nothing downloading")`), "Descargas vacía");

	console.log("temporizador y papelera");
	await pulsar("Sleep timer");
	await pulsar("30 minutes");
	await hasta(`document.querySelector('.pb__right button[aria-label^="Stops at"]') !== null`, "temporizador puesto");
	await invocar("library_delete_track", { trackId: "T0000000003" });
	await js(`location.hash = "#/settings"`);
	await dormir(600);
	await pulsar("Storage", ".vista");
	await hasta(`document.querySelector("#app, body").textContent.includes("Trash")`, "Ajustes enseña la papelera");
	await hasta(`document.body.textContent.includes("Song 3")`, "con la canción borrada");
	await pulsar("Restore", ".vista");
	await dormir(500);
	check((await invocar("library_tracks", { filter: {}, sort: "titleAsc", page: { offset: 0, limit: 100 } })).items.some((x) => x.id === "T0000000003"), "restaurar la devuelve a la biblioteca");

	console.log("idiomas");
	await pulsar("General", ".vista");
	for (const [id, titulo] of [["es", "Ajustes"], ["it", "Impostazioni"], ["fr", "Paramètres"], ["de", "Einstellungen"], ["en", "Settings"]]) {
		await js(`(() => { const s = [...document.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === "de")); s.value = "${id}"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
		await hasta(`document.documentElement.lang === "${id}" && document.body.innerText.includes("${titulo}")`, id);
		for (const v of ["home", "library", "editor/T0000000001", "downloads", "settings"]) {
			await js(`location.hash = "#/${v}"`);
			await dormir(200);
			const m = await js(`(/\\[[a-z_]+\\.[a-z0-9_.]+\\]/.exec(document.body.innerText + [...document.querySelectorAll("[title],[aria-label]")].map((e) => e.title + e.getAttribute("aria-label")).join()) ?? [""])[0]`);
			if (m) check(false, `${id}/${v}: sin traducir ${m}`);
		}
	}
	console.log("móvil (390 px)");
	await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
	for (const v of ["home", "downloads", "settings"]) {
		await js(`location.hash = "#/${v}"`);
		await dormir(300);
		check(await js("document.documentElement.scrollWidth <= innerWidth"), `${v} no se sale de ancho`);
	}
	check(errores.length === 0, `sin errores en la consola${errores.length ? `:\n${errores.join("\n")}` : ""}`);
	s.close();
}
try {
	await main();
} catch (e) {
	fallos++;
	console.error(e);
} finally {
	for (const p of procesos) { p.removeAllListeners("exit"); p.kill("SIGKILL"); }
	await dormir(200);
	rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
console.log(fallos ? `${fallos} fallos` : "ui: todo bien");
process.exit(fallos ? 1 : 0);
