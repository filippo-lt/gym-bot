/** The bundled font for rendered images. Kept apart so the exercise card does not load Vega. */
import { fileURLToPath } from "node:url";

/** Family name of the bundled font; put it in the Vega-Lite `config.font`. */
export const FONT_FAMILY = "Inter";

export const FONT_PATH = fileURLToPath(
  new URL("../../assets/fonts/Inter_400Regular.ttf", import.meta.url),
);
