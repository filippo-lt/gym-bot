/**
 * Our own line drawings, for moves the Workout Guide set doesn't have (front lever and a few more).
 * A side-view figure is built from joints and round limbs. Pure: returns SVG text.
 */
type P = [number, number];

const LINE = "#fff";
/** Card background, used to hide the lines behind a limb. Same value as CARD_BG in card.ts. */
const BODY = "#1b2530";
const W = 4;

const f = (n: number) => n.toFixed(1);
const at = (p: P, deg: number, len: number): P => {
  const a = (deg * Math.PI) / 180;
  return [p[0] + len * Math.cos(a), p[1] - len * Math.sin(a)];
};
const add = (p: P, dx: number, dy: number): P => [p[0] + dx, p[1] + dy];

/** A round-ended limb, thicker at one end. */
function limb(a: P, b: P, ra: number, rb: number): string {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const t = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const s = Math.acos(Math.max(-1, Math.min(1, (ra - rb) / d)));
  const on = (c: P, r: number, ang: number): P => [
    c[0] + r * Math.cos(ang),
    c[1] + r * Math.sin(ang),
  ];
  const [a1, a2, b1, b2] = [on(a, ra, t + s), on(a, ra, t - s), on(b, rb, t + s), on(b, rb, t - s)];
  return `M${f(a1[0])} ${f(a1[1])}A${ra} ${ra} 0 1 1 ${f(a2[0])} ${f(a2[1])}L${f(b2[0])} ${f(b2[1])}A${rb} ${rb} 0 0 1 ${f(b1[0])} ${f(b1[1])}Z`;
}

/** Outline of several shapes together: stroke all, then fill all, so inner lines disappear. */
function merged(paths: string[]): string {
  const d = paths.join("");
  return `<path d="${d}" fill="${BODY}" stroke="${LINE}" stroke-width="${W * 2}" stroke-linejoin="round"/><path d="${d}" fill="${BODY}"/>`;
}
const line = (pts: P[], w = 3) =>
  `<path d="M${pts.map((p) => `${f(p[0])} ${f(p[1])}`).join("L")}" fill="none" stroke="${LINE}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

const UPPER = 72;
const FORE = 72;
const THIGH = 96;
const SHIN = 92;

/** Two-bone reach: the elbow, on the side given by `bend`. */
function elbow(shoulder: P, hand: P, bend: 1 | -1): P {
  const dx = hand[0] - shoulder[0];
  const dy = hand[1] - shoulder[1];
  const d = Math.min(Math.hypot(dx, dy), UPPER + FORE - 0.1);
  const along = (UPPER ** 2 - FORE ** 2 + d * d) / (2 * d);
  const off = Math.sqrt(Math.max(0, UPPER ** 2 - along ** 2)) * bend;
  return [shoulder[0] + (dx * along - dy * off) / d, shoulder[1] + (dy * along + dx * off) / d];
}

function arm(shoulder: P, hand: P, bend: 1 | -1): string {
  const e = elbow(shoulder, hand, bend);
  return merged([
    limb(shoulder, e, 17, 12),
    limb(e, hand, 12, 8),
    limb(hand, add(hand, 1, 0), 11, 11),
  ]);
}

/** Leg by angles (0 = right, 90 = up). `toe` is the foot's angle. */
function leg(hip: P, thigh: number, shin: number, toe: number): string {
  const k = at(hip, thigh, THIGH);
  const a = at(k, shin, SHIN);
  return (
    merged([limb(hip, k, 25, 16), limb(k, a, 16, 9), limb(a, at(a, toe, 24), 9, 6)]) +
    // Hem of the shorts.
    line([
      add(at(at(hip, thigh, 58), thigh + 90, 19), 0, 0),
      at(at(hip, thigh, 58), thigh - 90, 19),
    ])
  );
}

/** Torso from shoulder to hip, with neck and head. `head` is the direction of the head. */
function trunk(shoulder: P, hip: P, head: number): string {
  const mid: P = [(shoulder[0] + hip[0]) / 2, (shoulder[1] + hip[1]) / 2];
  const h = at(shoulder, head, 54);
  return (
    merged([limb(shoulder, at(shoulder, head, 40), 13, 11)]) +
    merged([limb(at(h, head, -6), at(h, head, 8), 21, 23)]) +
    merged([limb(shoulder, mid, 29, 24), limb(mid, hip, 24, 25)])
  );
}

/** A bar seen at an angle, through the hands. */
function bar(p: P): string {
  const a = add(p, -95, 20);
  const b = add(p, 95, -20);
  return merged([limb(a, b, 5, 5)]);
}
const floor = (y: number) =>
  line(
    [
      [14, y],
      [498, y],
    ],
    4,
  );
function dumbbell(p: P): string {
  return (
    merged([limb(add(p, 0, -1), add(p, 0, 1), 19, 19)]) + merged([limb(p, add(p, 0, 1), 8, 8)])
  );
}

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><g transform="translate(13 10) scale(.95)">${body}</g></svg>\n`;

type LegPose = [thigh: number, shin: number, toe: number];

interface Hang {
  shoulder: P;
  /** Straight arms: the direction from shoulder to hands. */
  arms?: number;
  /** Bent arms: where the near hand holds the bar. */
  hand?: P;
  /** Direction from shoulder to hip. */
  torso: number;
  near: LegPose;
  far?: LegPose;
  head?: number;
  /** A loop band from the bar, under the hips. */
  band?: boolean;
}

/** One strand on the near side: around the bar, down and under the hips. In colour, to stand out. */
function bandStrand(bar: P, hip: P): string {
  const top: P = [hip[0], bar[1] - ((hip[0] - bar[0]) * 20) / 95];
  const d = `M${f(top[0])} ${f(top[1] - 7)}L${f(hip[0])} ${f(hip[1] + 26)}`;
  return `<path d="${d}" fill="none" stroke="#f2b84b" stroke-width="11" stroke-linecap="round"/>`;
}

function hang(o: Hang): string {
  const hip = at(o.shoulder, o.torso, 122);
  const far = o.far ?? o.near;
  const nearHand = o.hand ?? at(o.shoulder, o.arms ?? 90, UPPER + FORE);
  const farHand = add(nearHand, 34, -7);
  const farShoulder = add(o.shoulder, 26, -6);
  return svg(
    arm(farShoulder, farHand, 1) +
      bar(add(nearHand, 17, -3.5)) +
      leg(add(hip, 6, -4), ...far) +
      trunk(o.shoulder, hip, o.head ?? o.torso + 180) +
      leg(hip, ...o.near) +
      arm(o.shoulder, nearHand, 1) +
      (o.band ? bandStrand(add(nearHand, 17, -3.5), hip) : ""),
  );
}

/** Front lever family: lying flat in the air, face up, straight arms to the bar. */
const lever = (near: LegPose, far?: LegPose, dx = 0): string =>
  hang({ shoulder: [104 + dx, 300], arms: 66, torso: 0, near, far });

const TUCK: LegPose = [112, -28, -20];

interface Lying {
  hand: P;
  bend: 1 | -1;
  bench: boolean;
}
function lying({ hand, bend, bench }: Lying): string {
  const y = bench ? 300 : 372;
  const shoulder: P = [170, y];
  const hip: P = [292, y + 2];
  const ground = 402;
  const legs = bench ? leg(hip, -8, -96, 0) : leg(hip, 48, -62, 0);
  const seat = bench
    ? merged([limb([110, 336], [312, 336], 8, 8)]) +
      line(
        [
          [140, 344],
          [140, ground],
        ],
        5,
      ) +
      line(
        [
          [285, 344],
          [285, ground],
        ],
        5,
      )
    : "";
  return svg(
    floor(ground) +
      seat +
      legs +
      trunk(shoulder, hip, 180) +
      dumbbell(hand) +
      arm(shoulder, hand, bend),
  );
}

function sideLying(up: boolean): string {
  const shoulder: P = [128, 330];
  const hip: P = [250, 340];
  const e = at(shoulder, -4, 72);
  const hand = at(e, up ? 78 : -48, 66);
  return svg(
    floor(396) +
      leg(add(hip, 0, 8), -10, -4, 0) +
      leg(hip, -2, -4, 0) +
      trunk(shoulder, hip, 178) +
      dumbbell(hand) +
      merged([
        limb(shoulder, e, 17, 12),
        limb(e, hand, 12, 8),
        limb(hand, add(hand, 1, 0), 11, 11),
      ]),
  );
}

function planche(down: boolean): string {
  const ground = 380;
  const hand: P = [208, ground - 12];
  const shoulder: P = down ? [140, 332] : [146, 233];
  const hip = at(shoulder, down ? -2 : -14, 122);
  const legs: LegPose = down ? [-5, -5, -70] : [-18, -20, -75];
  return svg(
    floor(ground + 2) +
      leg(hip, ...legs) +
      trunk(shoulder, hip, down ? 172 : 160) +
      arm(shoulder, hand, down ? -1 : 1),
  );
}

export const FIGURES: Record<string, string> = {
  "own-front-lever-tuck": lever(TUCK, undefined, 60),
  "own-front-lever-tuck-band": hang({
    shoulder: [164, 300],
    arms: 66,
    torso: 0,
    near: TUCK,
    band: true,
  }),
  "own-front-lever-advanced-tuck": lever([84, -6, -6], undefined, 40),
  "own-front-lever-one-leg": lever([0, 0, -4], TUCK),
  "own-front-lever-straddle": lever([-20, -20, -24], [20, 20, 16]),
  "own-front-lever-full": lever([0, 0, -4]),
  "own-hang-tuck": hang({
    shoulder: [226, 210],
    arms: 88,
    torso: -88,
    near: [12, -84, -40],
    head: 80,
  }),
  "own-hang": hang({
    shoulder: [236, 178],
    arms: 89,
    torso: -90,
    near: [-88, -92, -80],
    head: 78,
  }),
  "own-toes-to-bar": hang({
    shoulder: [176, 226],
    arms: 62,
    torso: -36,
    near: [96, 104, 118],
    head: 122,
  }),
  "own-front-lever-row-top": hang({
    shoulder: [168, 270],
    hand: [252, 226],
    torso: 0,
    near: TUCK,
  }),
  "own-inverted-hang": hang({
    shoulder: [226, 344],
    arms: 78,
    torso: 88,
    near: [89, 90, 90],
    head: 266,
  }),
  "own-floor-press-top": lying({ hand: [174, 229], bend: 1, bench: false }),
  "own-floor-press-bottom": lying({ hand: [222, 310], bend: 1, bench: false }),
  "own-pullover-top": lying({ hand: [178, 158], bend: 1, bench: true }),
  "own-pullover-bottom": lying({ hand: [40, 246], bend: -1, bench: true }),
  "own-external-rotation-bottom": sideLying(false),
  "own-external-rotation-top": sideLying(true),
  "own-pseudo-planche-top": planche(false),
  "own-pseudo-planche-bottom": planche(true),
};
