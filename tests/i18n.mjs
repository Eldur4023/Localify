// Los cinco catálogos tienen las mismas claves y parámetros, y toda clave escrita en el código existe.
import { readdirSync, readFileSync } from "node:fs";
const raiz = new URL("../app/public/src/", import.meta.url);
const idiomas = ["en", "es", "it", "fr", "de"];
const cat = {};
for (const id of idiomas) cat[id] = (await import(new URL(`i18n/${id}.js`, raiz))).default;
const params = (s) => [...s.matchAll(/\{\w+\}/g)].map(String).sort().join();
const fallos = [];
for (const id of idiomas) {
	for (const k in cat.en) if (!cat[id][k]) fallos.push(`${id}: falta ${k}`);
		else if (params(cat[id][k]) !== params(cat.en[k])) fallos.push(`${id}: parámetros de ${k}`);
	for (const k in cat[id]) if (!(k in cat.en)) fallos.push(`${id}: sobra ${k}`);
}
const grupos = new Set(Object.keys(cat.en).map((k) => k.split(".")[0]));
for (const f of readdirSync(raiz, { recursive: true })) {
	if (!f.endsWith(".js") || f.startsWith("i18n/")) continue;
	for (const [, k] of readFileSync(new URL(f, raiz), "utf8").matchAll(/\bt\(\s*"([a-z_]+\.[a-z0-9_.]+)"/g))
		if (!(k in cat.en)) fallos.push(`${f}: no existe ${k}`);
	// Claves sueltas (tablas, ternarios): solo las que parecen de un grupo conocido.
	for (const [, k, g] of readFileSync(new URL(f, raiz), "utf8").matchAll(/"((editor|downloads|sleep|trash|menu|match|finalize|verify)\.[a-z_0-9]+)"/g))
		if (grupos.has(g) && !(k in cat.en)) fallos.push(`${f}: no existe ${k}`);
}
if (fallos.length) { console.error([...new Set(fallos)].join("\n")); process.exit(1); }
console.log("i18n: ok");
