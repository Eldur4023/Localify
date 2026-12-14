import { LocalifyError } from "../ipc/client.js";
import { t } from "../i18n/index.js";
/** Texto de un error del backend, traducido si es tipado. */
export function textoDeError(e) {
	return e instanceof LocalifyError ? t(e.api.messageKey) : String(e);
}
