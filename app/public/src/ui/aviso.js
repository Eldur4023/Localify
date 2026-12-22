import { nodo } from "./dom.js";
/**
* Aviso breve abajo de la pantalla, con una acción opcional ("Deshacer").
*
* No es un error (para eso, `mostrarError`): se va solo, y el siguiente sustituye al anterior.
*/
let actual = null;
export function avisar(texto, accion = null) {
	actual?.remove();
	const el = nodo("div", "aviso");
	el.setAttribute("role", "status");
	el.append(nodo("span", "", texto));
	if (accion) {
		const b = nodo("button", "aviso__accion", accion.texto);
		b.type = "button";
		b.addEventListener("click", () => {
			el.remove();
			accion.ejecutar();
		});
		el.append(b);
	}
	document.body.append(el);
	actual = el;
	setTimeout(() => el.remove(), accion ? 10e3 : 5e3);
}
