// Reordenar dentro de una playlist no debe añadir la pista otra vez.  node tests/dnd.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const codigo = readFileSync(new URL("../app/public/src/ui/dnd.js", import.meta.url), "utf8");
const { zonaDeSoltado, TIPO_ENTRADA, TIPO_PISTAS } = await import("data:text/javascript," + encodeURIComponent(codigo));

function soltar(datos, ignorar) {
	const el = new EventTarget();
	el.classList = { add() {}, remove() {} };
	const recibidos = [];
	zonaDeSoltado(el, TIPO_PISTAS, (ids) => recibidos.push(...ids), ignorar);
	const e = new Event("drop");
	e.dataTransfer = { types: Object.keys(datos), getData: (t) => datos[t] ?? "" };
	el.dispatchEvent(e);
	return recibidos;
}
const deFuera = { [TIPO_PISTAS]: '["a"]' };
const fila = { ...deFuera, [TIPO_ENTRADA]: "e1" };
assert.deepEqual(soltar(fila, TIPO_ENTRADA), [], "reordenar no añade");
assert.deepEqual(soltar(deFuera, TIPO_ENTRADA), ["a"], "soltar desde fuera añade");
assert.deepEqual(soltar(fila), ["a"], "una fila soltada en la barra lateral se añade");
console.log("ok");
