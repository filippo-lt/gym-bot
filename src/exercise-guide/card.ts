/**
 * The exercise card: name, muscles, one or two line drawings and a credit, as SVG rendered by
 * resvg with the bundled font only. No Vega here: it must stay cheap to load.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { FONT_FAMILY, FONT_PATH } from "../charts/font.js";
import type { ExerciseGuide } from "./guides.js";

export const CARD_BG = "#1b2530";

const ASSETS = fileURLToPath(new URL("../../assets/exercises/", import.meta.url));
const WIDTH = 1200;
const MARGIN = 40;
/** Space between two panels, where the arrow sits. */
const GAP = 80;
const PANEL_TOP = 172;
const PANEL_MIN_H = 380;
const PANEL_MAX_H = 640;
/** Space between the drawing and the panel border. */
const INSET = 16;
const NAME_SIZE = 52;
/** Average glyph width of Inter as a share of the font size (on the wide side). */
const GLYPH = 0.58;
const CREDIT = "Art: Bryl Lim, Everkinetic · CC BY-SA 4.0";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const escXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function loadFrame(frame: string): { inner: string; box: Box } {
  const svg = readFileSync(`${ASSETS}${frame}.svg`, "utf8");
  const bbox = new Resvg(svg, { font: { loadSystemFonts: false } }).getBBox();
  const inner = svg.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>"));
  const box = bbox
    ? { x: bbox.x, y: bbox.y, w: bbox.width, h: bbox.height }
    : { x: 0, y: 0, w: 512, h: 512 };
  return { inner, box };
}

function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

function pad(b: Box): Box {
  const p = Math.max(8, Math.max(b.w, b.h) * 0.03);
  return { x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p };
}

/** The drawing a frame comes from: its name before the last dash. */
const drawing = (frame: string) => frame.slice(0, frame.lastIndexOf("-"));

const text = (
  x: number,
  y: number,
  size: number,
  fill: string,
  body: string,
  anchor: "start" | "middle" | "end" = "start",
) =>
  `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${size}" fill="${fill}" text-anchor="${anchor}">${escXml(body)}</text>`;

export function cardSvg(name: string, guide: ExerciseGuide): string {
  const frames = guide.frames.map(loadFrame);
  // Two frames of one drawing share the crop, so the figure stays put between them.
  const shared =
    new Set(guide.frames.map(drawing)).size === 1 ? union(frames.map((f) => f.box)) : null;
  let boxes = frames.map((f) => pad(shared ?? f.box));
  // Our own drawings use one scale: same crop size for both, each centred on its figure.
  if (guide.frames.every((f) => f.startsWith("own-"))) {
    const w = Math.max(...boxes.map((b) => b.w));
    const h = Math.max(...boxes.map((b) => b.h));
    boxes = boxes.map((b) => ({ x: b.x - (w - b.w) / 2, y: b.y - (h - b.h) / 2, w, h }));
  }
  const count = frames.length;
  const panelW = (WIDTH - 2 * MARGIN - GAP * (count - 1)) / count;
  const fit = Math.max(...boxes.map((b) => ((panelW - 2 * INSET) * b.h) / b.w)) + 2 * INSET;
  const panelH = Math.round(Math.min(PANEL_MAX_H, Math.max(PANEL_MIN_H, fit)));
  const labelY = PANEL_TOP + panelH + 48;
  const credit = guide.frames.some((f) => !f.startsWith("own-"));
  const height = labelY + (credit ? 62 : 32);

  const nameSize = Math.min(NAME_SIZE, Math.floor((WIDTH - 2 * MARGIN) / (name.length * GLYPH)));
  const parts = [
    `<rect width="${WIDTH}" height="${height}" fill="${CARD_BG}"/>`,
    text(MARGIN, 82, nameSize, "#ffffff", name),
    text(MARGIN, 134, 30, "#9fb0c0", guide.muscles),
  ];
  frames.forEach((f, i) => {
    const x = MARGIN + i * (panelW + GAP);
    const b = boxes[i] as Box;
    parts.push(
      `<rect x="${x}" y="${PANEL_TOP}" width="${panelW}" height="${panelH}" rx="18" fill="none" stroke="#3a4a5a" stroke-width="2"/>`,
      `<svg x="${x + INSET}" y="${PANEL_TOP + INSET}" width="${panelW - 2 * INSET}" height="${panelH - 2 * INSET}" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" preserveAspectRatio="xMidYMid meet">${f.inner}</svg>`,
      text(x + panelW / 2, labelY, 34, "#ffffff", guide.labels[i] ?? "", "middle"),
    );
    if (i > 0) {
      const mid = x - GAP / 2;
      const y = PANEL_TOP + panelH / 2;
      parts.push(
        `<path d="M${mid - 24} ${y}H${mid + 20}M${mid + 4} ${y - 18}L${mid + 22} ${y}L${mid + 4} ${y + 18}" fill="none" stroke="#9fb0c0" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    }
  });
  if (credit) parts.push(text(WIDTH - MARGIN, height - 18, 20, "#8294a6", CREDIT, "end"));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">${parts.join("")}</svg>`;
}

export function renderCard(name: string, guide: ExerciseGuide): Buffer {
  return new Resvg(cardSvg(name, guide), {
    font: { loadSystemFonts: false, fontFiles: [FONT_PATH], defaultFontFamily: FONT_FAMILY },
    background: CARD_BG,
  })
    .render()
    .asPng();
}
