// Modelo del editor de audio (lista de clips): node tests/editor-modelo.mjs
import assert from "node:assert/strict";
const { partir, tramos, renderizar, fundir, leerTiempo, sonoridad } = await import("../app/public/src/views/editor.js").catch(async () => {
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
// fundidos: por trozos da lo mismo que de una vez
const rec = { a: 0, b: 10, fi: 4, fo: 4 };
const unos = () => [new Float32Array(10).fill(1)];
const entero = Array.from(fundir(unos(), 0, rec)[0]);
assert.deepEqual(entero, [0, 0.25, 0.5, 0.75, 1, 1, 1, 0.75, 0.5, 0.25]);
assert.deepEqual([...fundir([new Float32Array(3).fill(1)], 0, rec)[0], ...fundir([new Float32Array(7).fill(1)], 3, rec)[0]], entero);
assert.equal(leerTiempo("1:23.5"), 83.5);
assert.equal(leerTiempo("83,5"), 83.5);
assert.equal(leerTiempo("abc"), null);
assert.equal(leerTiempo(""), null);
// BS.1770: un seno de 997 Hz a 0 dBFS en un canal son -3.01 LUFS
const seno = (g) => [Float32Array.from({ length: 48000 * 2 }, (_, i) => g * Math.sin(2 * Math.PI * 997 * i / 48000))];
assert.ok(Math.abs(sonoridad(seno(1), 48000) + 3.01) < 0.1, String(sonoridad(seno(1), 48000)));
assert.ok(Math.abs(sonoridad(seno(0.1), 48000) + 23.01) < 0.1);
assert.equal(sonoridad([new Float32Array(48000)], 48000), -Infinity);
console.log("editor: modelo ok");
