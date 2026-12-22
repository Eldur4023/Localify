/**
* Traducción.
*
* El backend nunca devuelve texto traducido: devuelve claves y parámetros.
* Traducir es presentación, y mantenerlo aquí permite cambiar de
* idioma sin volver a consultar nada ni reiniciar.
*
* ## Cambio en caliente
*
* Los elementos que muestran texto se registran con [`traducible`]. Al cambiar
* de idioma se recorren y se vuelven a rellenar. No hay reconstrucción de
* vistas ni pérdida de estado: la lista sigue por donde iba y el reproductor no
* se entera.
*
* Se usa un `WeakRef` por elemento: un nodo que se va del DOM no debe
* mantenerse vivo solo porque tradujo texto una vez.
*
* ## Una clave que falta se ve
*
* Devuelve la clave entre corchetes en vez de una cadena vacía. Un hueco en
* blanco pasa desapercibido durante meses; `[playlist.rename]` en pantalla se
* arregla el mismo día.
*/
// Solo se carga el catálogo del idioma activo (los otros, al cambiar). Todos
// tienen las mismas claves, así que no hace falta catálogo de respaldo.
// shortcut: top-level await (WebKitGTK >= 2.34, WebView >= 89); si falta, pasar a import estático.
const CATALOGOS = {};
async function cargarCatalogo(id) {
	CATALOGOS[id] ??= (await import(`./${id}.js`)).default;
}
/** Idiomas disponibles, cada uno con su propio nombre. */
export const IDIOMAS = { en: "English", es: "Español", it: "Italiano", fr: "Français", de: "Deutsch" };
/** Clave del ajuste guardado en el navegador. */
const ALMACEN = "localify.idioma";
let actual = detectar();
await cargarCatalogo(actual);
/**
* Idioma inicial.
*
* Se prefiere lo que el usuario eligió; si no ha elegido, el del sistema. Que
* la primera impresión esté en su idioma importa más que cualquier ajuste que
* tenga que ir a buscar.
*/
function detectar() {
	const guardado = globalThis.localStorage?.getItem(ALMACEN);
	if (guardado in IDIOMAS) return guardado;
	const sistema = globalThis.navigator?.language?.slice(0, 2);
	return sistema in IDIOMAS ? sistema : "en";
}
const registrados = [];
const oyentes = new Set();
/**
* Texto de una clave, con sus parámetros sustituidos.
*
* Los parámetros van como `{nombre}` en el catálogo. Se sustituyen por texto
* plano: el resultado siempre se asigna a `textContent`, nunca a `innerHTML`,
* así que un nombre de playlist con `<script>` es solo texto.
*/
export function t(clave, params) {
	const plantilla = CATALOGOS[actual][clave];
	if (plantilla === undefined) return `[${clave}]`;
	if (!params) return plantilla;
	return plantilla.replace(/\{(\w+)\}/g, (coincidencia, nombre) => {
		const valor = params[nombre];
		return valor === undefined ? coincidencia : String(valor);
	});
}
/**
* Registra un elemento para que se retraduzca al cambiar de idioma.
*
* Devuelve el propio elemento, para poder encadenarlo al construirlo.
*/
export function traducible(el, aplicar) {
	aplicar(el);
	registrados.push({
		ref: new WeakRef(el),
		aplicar
	});
	return el;
}
/** Idioma en uso. */
export function idioma() {
	return actual;
}
/** Cambia de idioma y repinta todo lo registrado. */
export async function cambiarIdioma(nuevo) {
	if (nuevo === actual) return;
	await cargarCatalogo(nuevo);
	actual = nuevo;
	globalThis.localStorage?.setItem(ALMACEN, nuevo);
	document.documentElement.lang = nuevo;
	// Se recorre de atrás adelante para poder quitar los nodos muertos sin
	// desordenar los índices que quedan por visitar.
	for (let i = registrados.length - 1; i >= 0; i -= 1) {
		const registro = registrados[i];
		const el = registro?.ref.deref();
		if (!registro || !el) {
			registrados.splice(i, 1);
			continue;
		}
		registro.aplicar(el);
	}
	for (const oyente of oyentes) oyente();
}
/**
* Avisa cuando cambia el idioma.
*
* Para lo que no es un elemento con texto: una lista virtualizada tiene que
* repintar sus filas, que se rellenan bajo demanda y no están registradas.
*/
export function alCambiarIdioma(oyente) {
	oyentes.add(oyente);
	return () => oyentes.delete(oyente);
}
document.documentElement.lang = actual;
