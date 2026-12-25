import { Resvg } from "@resvg/resvg-js";
import * as vega from "vega";
import type { TopLevelSpec } from "vega-lite";
import * as vl from "vega-lite";
import { FONT_FAMILY, FONT_PATH } from "./font.js";

export { FONT_FAMILY, FONT_PATH };

/** Vega-Lite spec → SVG (Vega headless) → PNG (resvg, bundled font only). */
export async function renderPng(
  spec: TopLevelSpec,
  opts: { width?: number } = {},
): Promise<Buffer> {
  const view = new vega.View(vega.parse(vl.compile(spec).spec), { renderer: "none" });
  let svg: string;
  try {
    svg = await view.toSVG();
  } finally {
    view.finalize();
  }
  return new Resvg(svg, {
    font: { loadSystemFonts: false, fontFiles: [FONT_PATH], defaultFontFamily: FONT_FAMILY },
    fitTo: { mode: "width", value: opts.width ?? 1000 },
    background: "white",
  })
    .render()
    .asPng();
}
