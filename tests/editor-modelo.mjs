// Modelo del editor de audio (lista de clips): node tests/editor-modelo.mjs
import assert from "node:assert/strict";
const { partir, tramos, renderizar } = await import("../app/public/src/views/editor.js").catch(async () => {
	// el módulo importa cosas del navegador: se cargan solo las funciones puras
	const fs = await import("node:fs");
	const src = fs.readFileSync(new URL("../app/public/src/views/editor.js", import.meta.url), "utf8");
	const puro = src.slice(src.indexOf("const largo"), src.indexOf("/** WAV PCM"));
	return import(`data:text/javascript,${encodeURIComponent(puro)}`);
});
const pcm = [Float32Array.from({ length: 10 }, (_, i) => i)];
const base = [{ ch: pcm, ini: 0, fin: 10 }];
const vals = (c) => Array.from(renderizar(c, 1)[0]);
const [x, m, y] = tramos(base, 3, 6);
assert.deepEqual(vals(m), [3, 4, 5]);
assert.deepEqual(vals([...x, ...y]), [0, 1, 2, 6, 7, 8, 9]); // borrar
assert.deepEqual(vals([...x, ...m, ...m, ...y]), [0, 1, 2, 3, 4, 5, 3, 4, 5, 6, 7, 8, 9]); // pegar
assert.deepEqual(vals([...x, { ch: null, ini: 0, fin: 3 }, ...y]), [0, 1, 2, 0, 0, 0, 6, 7, 8, 9]); // silencio
const [a, b] = partir(base, 4);
assert.equal(a.length + b.length, 2);
assert.deepEqual(vals([...a, ...b]), vals(base)); // dividir no cambia el audio
assert.deepEqual(vals(tramos([...a, ...b], 2, 8)[1]), [2, 3, 4, 5, 6, 7]); // a través de dos clips
console.log("editor: modelo ok");
