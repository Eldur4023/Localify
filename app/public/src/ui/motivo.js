import { t } from "../i18n/index.js";
/** Motivos de fallo de una descarga que tienen texto propio. */
const MOTIVOS = new Set([
	"download.failed", "download.bot_check", "download.provider_rejected", "download.interrupted", "download.timeout",
	"match.not_found", "match.low_confidence", "match.nothing_to_search",
	"verify.duration_mismatch", "finalize.transcode_failed", "finalize.missing_file"
]);
/** "download.failed: ERROR: ..." = una clave conocida y, a veces, lo que dijo yt-dlp. */
export function motivo(crudo) {
	const [clave, ...resto] = crudo.split(": ");
	const conocida = MOTIVOS.has(clave);
	return { texto: t(conocida ? clave : "download.failed"), detalle: conocida ? resto.join(": ") : crudo };
}
