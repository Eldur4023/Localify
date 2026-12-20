/**
* Lo que se puede hacer con una playlist.
*
* ## Por qué vive aquí y no en cada pantalla
*
* Una playlist se maneja desde dos sitios: su ficha y la barra lateral. Cuando
* cada uno tenía sus botones, la barra lateral no tenía ninguno —había que
* entrar en la playlist para renombrarla— y la ficha acabó con dos botones
* distintos que usaban el mismo icono de cerrar.
*
* Con las acciones en un sitio, el clic derecho ofrece lo mismo esté donde
* esté, y añadir una nueva la pone en los dos a la vez.
*/
import { playlists } from "../ipc/client.js";
import { t } from "../i18n/index.js";
import { confirmar, pedirTexto } from "./dialogo.js";
import { mostrarError } from "./error-overlay.js";
import { elegirImagen } from "./recortar-imagen.js";
/** Pide el nombre nuevo y lo aplica. */
export async function renombrar(p, reacciones) {
	const nuevo = await pedirTexto({
		titulo: t("playlist.rename"),
		etiqueta: t("playlist.name"),
		valor: p.name,
		maxLength: 100
	});
	if (!nuevo || nuevo === p.name) return;
	await playlists.rename(p.id, nuevo);
	reacciones.alCambiar?.();
}
/**
* Cambia la descripción.
*
* ## Va en su propio diálogo, no junto al nombre
*
* Son dos gestos distintos: el nombre se corrige al vuelo y la descripción se
* escribe. Un diálogo con los dos campos obligaría a pasar por el nombre cada
* vez que alguien solo quiere retocar una frase, y a decidir qué pasa si se
* cambian los dos y uno falla.
*
* Vaciar el campo **quita** la descripción: es lo que espera quien la borra, y
* evita tener que ofrecer un "quitar descripción" aparte.
*/
async function describir(p, reacciones) {
	const nueva = await pedirTexto({
		titulo: t("playlist.describe"),
		etiqueta: t("playlist.description"),
		valor: p.description ?? "",
		maxLength: 500,
		// Una descripción es un párrafo. Con un campo de una línea, releer lo
		// escrito obliga a recorrerlo con el cursor.
		multilinea: true,
		// Sin esto, borrarla del todo sería imposible: el diálogo trata la cadena
		// vacía como "cancelar" y no habría forma de quitar lo que se puso.
		permitirVacio: true
	});
	if (nueva === null) return;
	const limpia = nueva.trim();
	await playlists.setDescription(p.id, limpia.length > 0 ? limpia : null);
	reacciones.alCambiar?.();
}
/**
* Abre el selector, recorta la imagen elegida y la sube: el backend guarda su
* propia copia en la biblioteca, así no depende de dónde estaba el original.
*/
export async function cambiarFoto(p, reacciones) {
	const imagen = await elegirImagen();
	if (!imagen) return;
	try {
		await playlists.uploadCover(p.id, imagen);
		reacciones.alCambiar?.();
	} catch (e) {
		mostrarError(t("playlist.cover_failed"), String(e));
	}
}
/** Quita la foto propia y devuelve la playlist al mosaico. */
async function quitarFoto(p, reacciones) {
	await playlists.clearCover(p.id);
	reacciones.alCambiar?.();
}
/** Pide confirmación y borra. */
export async function borrar(p, reacciones) {
	const seguro = await confirmar(t("playlist.delete_confirm", { name: p.name }), t("playlist.delete"));
	if (!seguro) return;
	await playlists.remove(p.id);
	reacciones.alBorrar?.();
}
/** Exporta los nombres de las canciones, en el orden en que se están viendo (`p.sort`). */
async function exportar(p) {
	try {
		const r = await playlists.exportNames(p.id, p.sort ?? "");
		if (r.text !== undefined) await navigator.clipboard.writeText(r.text);
	} catch (e) {
		mostrarError(t("playlist.export_failed"), String(e));
	}
}
/** Menú contextual de una playlist. */
export function opcionesDePlaylist(p, reacciones = {}) {
	const menu = [
		{
			clave: "rename",
			etiqueta: t("playlist.rename"),
			ejecutar: () => renombrar(p, reacciones)
		},
		{
			clave: "describe",
			etiqueta: t("playlist.describe"),
			ejecutar: () => describir(p, reacciones)
		},
		{
			clave: "cover",
			etiqueta: t("playlist.cover"),
			icono: "plus",
			ejecutar: () => cambiarFoto(p, reacciones)
		}
	];
	menu.push({
		clave: "download",
		etiqueta: t("playlist.download"),
		icono: "download",
		ejecutar: () => void playlists.download(p.id).catch((e) => mostrarError(t("playlist.download"), String(e)))
	});
	menu.push({
		clave: "export",
		etiqueta: t(globalThis.AndroidBridge ? "playlist.copy_names" : "playlist.export"),
		icono: "copy",
		ejecutar: () => void exportar(p)
	});
	// Solo si hay algo que quitar: una opción permanentemente inerte enseña a
	// desconfiar del menú entero.
	if (p.hasOwnCover) {
		menu.push({
			clave: "cover_remove",
			etiqueta: t("playlist.cover_remove"),
			icono: "close",
			ejecutar: () => quitarFoto(p, reacciones)
		});
	}
	menu.push({
		clave: "delete",
		separar: true,
		peligrosa: true,
		etiqueta: t("playlist.delete"),
		icono: "close",
		ejecutar: () => borrar(p, reacciones)
	});
	return menu;
}
