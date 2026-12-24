/** Pictures in this folder are captured at device scale 2. */
const DOUBLE_SCALE_FOLDER = "/images/docs/shots/";

/** Used when a picture's own size cannot be read. */
const FALLBACK_SIZE = { width: 800, height: 400 };

/**
 * The size, in CSS pixels, at which a documentation picture is shown.
 *
 * Screenshots are shown at half their file size; every other picture is shown
 * at its file size.
 */
export function pictureDisplaySize(
	src: string,
	width: number | string | undefined,
	height: number | string | undefined
): { width: number; height: number } {
	const fileWidth = Number(width);
	const fileHeight = Number(height);

	if (!(fileWidth > 0 && fileHeight > 0)) {
		return FALLBACK_SIZE;
	}

	const scale = src.startsWith(DOUBLE_SCALE_FOLDER) ? 2 : 1;

	return { width: fileWidth / scale, height: fileHeight / scale };
}
