// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { angle, box, each, FACE_ORIGIN, flat, IN, M, post, side, size, type Piece } from "./piece";
import { circle, frame, nest, rect, rounded, type Frame, type Sculpture, type V3 } from "./sculpt";
import { arc, bent, boltHead, facing, GALVANIZED, hex, nailing, nutOn, PRIMED, sheet, STEEL, thread, WELD, ZINC } from "./stock";

/**
 * Connection hardware of common kinds. Every shape and hole pattern here is our own and generic: none copies a maker's
 * part, and nothing about strength, fastener schedule or approval is stated or implied.
 */

const STEEL_ONLY = [M.connectorPlate];
const GENERIC = "Generic: not a maker's part, and no strength or nailing schedule is implied.";
const grid = (x0: number, x1: number, y0: number, y1: number, nx: number, ny: number, stagger = 0): Vec2[] =>
  Array.from({ length: ny }, (_, j) => Array.from({ length: nx }, (_, i) => ({ x: nx === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (nx - 1), y: (ny === 1 ? (y0 + y1) / 2 : y0 + ((y1 - y0) * j) / (ny - 1)) + (i % 2) * stagger }))).flat();
const DEG = Math.PI / 180;
const FLANGE = 34;

interface HangerShape { readonly width: number; readonly height: number; readonly seat: number; readonly t: number; readonly skew: number; readonly slope: number }

/** A face-mounted hanger folded from one sheet: seat, two sides and two nailing flanges, with rounded folds. */
function hanger(s: Sculpture, { width, height, seat, t, skew, slope }: HangerShape): void {
  const o = width / 2 + t, R = t + 3, low = R + 5;
  const [k, p] = [skew * DEG, slope * DEG];
  const joist: Frame = frame([0, 0, 0], [Math.cos(k), Math.sin(k), 0], [-Math.sin(k), Math.cos(k), 0]);
  // The trough: a U folded round the joist's underside, square to its slope.
  const fold: Vec2[] = [{ x: -o, y: low }, ...arc(-o + R, R - t, R, 180, 270), ...arc(o - R, R - t, R, 270, 360), { x: o, y: low }];
  const trough = nest(joist, frame([0, 0, 0], [0, 1, 0], [-Math.sin(p), 0, Math.cos(p)]));
  const lag = o * Math.tan(Math.abs(k));
  bent(s, GALVANIZED, trough, fold, t, lag + t, seat / Math.cos(p));
  if (lag > 1) s.prism(GALVANIZED, [{ x: -lag, y: -o * Math.sign(k) }, { x: lag + t, y: -o * Math.sign(k) }, { x: lag + t, y: o * Math.sign(k) }], joist, -t, 0);
  for (const hand of [-1, 1] as const) {
    const from = hand * o * Math.tan(k);
    const line = (x: number) => x * Math.tan(p) + low / Math.cos(p);
    const top = height - 2;
    const outline = [{ x: from + (lag > 1 ? 0 : t), y: line(from) }, { x: seat, y: line(seat) }, { x: seat, y: line(seat) + (top - line(seat)) * 0.42 }, { x: Math.max(from + 16, seat * 0.62), y: top }, { x: from + (lag > 1 ? 0 : t), y: top }];
    const x = Math.max(from + 13, seat * 0.4);
    const at = nailing([{ x: x + 8, y: line(x + 8) + 16 }, { x, y: (line(x) + top) / 2 }, { x, y: top - 16 }], 2.6, 3);
    // The side's outer face looks away from the joist.
    const f = hand > 0 ? nest(joist, { at: [0, o - t, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }) : nest(joist, { at: [0, -o + t, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] });
    if (hand > 0) s.prism(GALVANIZED, outline, f, -t, 0, at.holes);
    else s.prism(GALVANIZED, outline, f, 0, t, at.holes);
    for (const q of at.heads) s.dome(ZINC, nest(joist, facing([q.x, hand * o, q.y], hand > 0 ? "+y" : "-y")), 0, 0, 4, 1.4);
    // The flange against the carrying beam, nailed through two columns of holes.
    const y0 = (o / Math.cos(k)) - 0.01, rows = Math.max(2, Math.min(9, Math.round((height - 24) / 36)));
    const wing = [{ x: hand * y0, y: 4 }, { x: hand * (y0 + FLANGE - 8), y: 4 }, { x: hand * (y0 + FLANGE), y: 14 }, { x: hand * (y0 + FLANGE), y: height - 10 }, { x: hand * (y0 + FLANGE - 8), y: height }, { x: hand * y0, y: height }];
    sheet(s, GALVANIZED, facing([0, 0, 0], "+x"), wing, t, nailing(grid(hand * (y0 + 11), hand * (y0 + 25), 18, height - 26, 2, rows, 9)));
  }
}
const hangerParams = (width: number, height: number) => [size("width", "Seat width", width, 30, 260), size("height", "Height", height, 80, 420), size("seat", "Seat length", 50, 38, 110)];
const O = "(width/2 + 1.6)";
const wings = (o: string) => [-1, 1].map((h) => box(M.connectorPlate, 0, 1.6, h < 0 ? `-${o} - ${FLANGE}` : o, h < 0 ? `-${o}` : `${o} + ${FLANGE}`, 0, "height"));

/** A square of holes for a plate's anchors. */
export const corners = (x: number, y: number, r: number, n = 14): Vec2[][] => [[-x, -y], [x, -y], [x, y], [-x, y]].map(([a = 0, b = 0]) => circle(a, b, r, n));
/** A fillet weld's bead round a rectangle on a plate. */
export function beadRound(s: Sculpture, f: Frame, x: number, y: number, leg: number): void {
  const ring: [number, number][] = [[-x, -y], [x, -y], [x, y], [-x, y]];
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % 4] ?? [0, 0];
    const l = Math.hypot(bx - ax, by - ay);
    const g = nest(f, frame([ax, ay, 0], [(by - ay) / l, -(bx - ax) / l, 0], [0, 0, 1]));
    // Its section looks along the edge; the frame's z runs back along it.
    s.prism(WELD, [{ x: 0, y: 0 }, { x: leg, y: 0 }, { x: leg * 0.45, y: leg * 0.45 }, { x: 0, y: leg }], g, -l, 0);
  });
}

export const HARDWARE_PIECES: readonly Piece[] = [
  {
    slug: "joist-hanger", name: "Joist hanger", category: "Connection hardware", component: "Hanger", materials: STEEL_ONLY, tags: ["joist hanger", "face mount", "sheet steel"], featured: true,
    description: `A face-mounted hanger folded from sheet steel, partly nailed. ${GENERIC}`, origin: FACE_ORIGIN, hosting: "free",
    params: hangerParams(1.5625 * IN, 7.5 * IN),
    body: [box(M.connectorPlate, 0, "seat", `-${O}`, O, -1.6, 0), box(M.connectorPlate, 0, "seat", `-${O}`, "-width/2", 0, "height"), box(M.connectorPlate, 0, "seat", "width/2", O, 0, "height"), ...wings(O)],
    plan: [0, "seat", `-${O} - ${FLANGE}`, `${O} + ${FLANGE}`],
    draw: (s, n) => hanger(s, { width: n("width"), height: n("height"), seat: n("seat"), t: 1.6, skew: 0, slope: 0 }),
  },
  {
    slug: "sloped-joist-hanger", name: "Sloped rafter hanger", category: "Connection hardware", component: "Hanger", materials: STEEL_ONLY, tags: ["hanger", "sloped", "rafter"],
    description: `A hanger whose seat follows a rafter's slope. ${GENERIC}`, origin: `${FACE_ORIGIN} The seat rises along +x; a negative slope falls.`, hosting: "free",
    params: [...hangerParams(1.5625 * IN, 7.5 * IN), angle("slope", "Seat slope", -26.565, -45, 45)],
    body: [side(M.connectorPlate, [[0, -1.6], ["seat", "seat*tan(slope) - 1.6"], ["seat", "seat*tan(slope)"], [0, 0]], `-${O}`, O), ...[["-1*(width/2 + 1.6)", "-width/2"], ["width/2", O]].map(([a = "", b = ""]) => side(M.connectorPlate, [[0, 0], ["seat", "seat*tan(slope)"], ["seat", "height"], [0, "height"]], a, b)), ...wings(O)],
    plan: [0, "seat", `-${O} - ${FLANGE}`, `${O} + ${FLANGE}`],
    draw: (s, n) => hanger(s, { width: n("width"), height: n("height"), seat: n("seat"), t: 1.6, skew: 0, slope: n("slope") }),
  },
  {
    slug: "skewed-joist-hanger", name: "Skewed joist hanger", category: "Connection hardware", component: "Hanger", materials: STEEL_ONLY, tags: ["hanger", "skewed", "angled joist"],
    description: `A hanger turned in plan for a joist that meets its beam at an angle. ${GENERIC}`, origin: `${FACE_ORIGIN} A positive skew turns the joist counter-clockwise.`, hosting: "free",
    params: [...hangerParams(1.5625 * IN, 7.5 * IN), angle("skew", "Skew", 45, 15, 50)],
    body: [flat(M.connectorPlate, [[0, `-${O}/cos(skew)`], ["seat*cos(skew) + (width/2 + 1.6)*sin(skew)", "seat*sin(skew) - (width/2 + 1.6)*cos(skew)"], ["seat*cos(skew) - (width/2 + 1.6)*sin(skew)", "seat*sin(skew) + (width/2 + 1.6)*cos(skew)"], [0, `${O}/cos(skew)`]], -1.6, 0),
      ...[-1, 1].map((h) => flat(M.connectorPlate, [["0", `${h}*(width/2 + 1.6)/cos(skew)`], [`seat*cos(skew) - ${h}*(width/2 + 1.6)*sin(skew)`, `seat*sin(skew) + ${h}*(width/2 + 1.6)*cos(skew)`], [`seat*cos(skew) - ${h}*(width/2)*sin(skew)`, `seat*sin(skew) + ${h}*(width/2)*cos(skew)`], ["0", `${h}*(width/2)/cos(skew)`]], 0, "height")), ...wings("((width/2 + 1.6)/cos(skew))")],
    plan: [0, "seat", `-${O}/cos(skew) - ${FLANGE}`, `${O}/cos(skew) + ${FLANGE}`],
    draw: (s, n) => {
      if (n("seat") < (n("width") / 2 + 1.6) * Math.tan(n("skew") * DEG) + 8) throw new Error("The seat is too short for the skew.");
      hanger(s, { width: n("width"), height: n("height"), seat: n("seat"), t: 1.6, skew: n("skew"), slope: 0 });
    },
  },
  {
    slug: "beam-hanger", name: "Welded top-flange beam hanger", category: "Connection hardware", component: "Hanger", materials: [M.steelPrimer], tags: ["beam hanger", "top flange", "welded plate"], featured: true,
    description: `A heavy hanger welded from plate that hooks over its carrying beam. ${GENERIC}`, origin: FACE_ORIGIN, hosting: "free",
    params: [size("width", "Seat width", 3.5625 * IN, 60, 320), size("height", "Height to the top of the carrying beam", 11.875 * IN, 150, 1000), size("seat", "Seat length", 3.5 * IN, 60, 160)],
    body: [box(M.steelPrimer, 0, "seat", "-width/2 - 4.8", "width/2 + 4.8", -9.5, 0), box(M.steelPrimer, 0, "seat", "-width/2 - 4.8", "-width/2", 0, "height*0.6"), box(M.steelPrimer, 0, "seat", "width/2", "width/2 + 4.8", 0, "height*0.6"), box(M.steelPrimer, 0, 4.8, "-width/2 - 45", "width/2 + 45", "height*0.45", "height"), box(M.steelPrimer, -65, 4.8, "-width/2 - 45", "width/2 + 45", "height", "height + 6.4")],
    plan: [-65, "seat", "-width/2 - 45", "width/2 + 45"],
    draw: (s, n) => {
      const [w, h, seat, t] = [n("width") / 2, n("height"), n("seat"), 4.8];
      s.box(PRIMED, [0, -w - t, -9.5], [seat, w + t, 0]);
      const el = (y: number): Frame => ({ at: [0, y, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] });
      const cheek = [{ x: t, y: 0 }, { x: seat, y: 0 }, { x: seat, y: h * 0.38 }, { x: seat * 0.55, y: h * 0.6 }, { x: t, y: h * 0.6 }];
      for (const y of [w, -w - t]) s.prism(PRIMED, cheek, el(y + t), 0, t, [circle(seat * 0.5, h * 0.18, 7), circle(seat * 0.5, h * 0.36, 7)]);
      for (const [y, to] of [[w + t, "+y"], [-w - t, "-y"]] as const) boltHead(s, facing([seat * 0.5, y, h * 0.18], to), 12.7);
      s.prism(PRIMED, rect(-w - 45, h * 0.45, w + 45, h), facing([0, 0, 0], "+x"), 0, t, [-1, 1].flatMap((k) => [0.58, 0.8].map((z) => circle(k * (w + 25), h * z, 7))));
      s.box(PRIMED, [0, -w - t, 0], [t, w + t, h * 0.45]);
      s.prism(PRIMED, rect(-65, -w - 45, t, w + 45), frame([0, 0, h]), 0, 6.4, [-1, 1].map((k) => circle(-34, k * (w + 18), 7)));
      for (const k of [-1, 1]) boltHead(s, frame([-34, k * (w + 18) * 0.35, h + 6.4]), 12.7);
      // Beads where each cheek meets the back plate and the seat.
      for (const k of [-1, 1]) {
        s.prism(WELD, [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }], frame([t, k * (w + t), h * 0.02], k > 0 ? [1, 0, 0] : [0, -1, 0], k > 0 ? [0, 1, 0] : [1, 0, 0]), 0, h * 0.57);
      }
    },
  },
  {
    slug: "hurricane-tie", name: "Hurricane tie", category: "Connection hardware", component: "Tie", materials: STEEL_ONLY, tags: ["hurricane tie", "rafter tie-down", "uplift connector"], featured: true,
    description: `A small folded tie from a wall's top plates to the side of a rafter. ${GENERIC}`,
    origin: "The fold, at the top of the wall plates. The lower wing runs along +x on the plates' face at y = 0; the upper wing runs along −y on the rafter's side at x = 0.", hosting: "free",
    params: [size("height", "Height", 6 * IN, 90, 300), size("wing", "Wing width", 1.5 * IN, 28, 70)],
    body: [box(M.connectorPlate, 0, "wing", -1.6, 0, "-height/2", "height*0.15"), box(M.connectorPlate, 0, 1.6, "-wing", 0, "-height*0.15", "height/2")], plan: [0, "wing", "-wing", 0],
    draw: (s, n) => {
      s.quarterTurn();
      const [h, w, t] = [n("height") / 2, n("wing"), 1.6];
      const at = (z: number) => z * h;
      // Below: against the plates, facing +x. Above: against the rafter, facing +y.
      sheet(s, GALVANIZED, facing([0, 0, 0], "+x"), [{ x: 4, y: at(-0.62) }, { x: w * 0.4, y: -h }, { x: w, y: -h }, { x: w, y: at(-0.3) }, { x: 4, y: at(0.3) }], t, nailing([{ x: w * 0.7, y: at(-0.84) }, { x: w * 0.45, y: at(-0.7) }, { x: w * 0.75, y: at(-0.55) }, { x: w * 0.4, y: at(-0.38) }, { x: w * 0.7, y: at(-0.28) }]));
      const up = [{ x: 4, y: at(-0.3) }, { x: w, y: at(0.3) }, { x: w, y: h }, { x: w * 0.4, y: h }, { x: 4, y: at(0.62) }];
      const nails = nailing([{ x: w * 0.7, y: at(0.84) }, { x: w * 0.45, y: at(0.7) }, { x: w * 0.75, y: at(0.55) }, { x: w * 0.4, y: at(0.38) }, { x: w * 0.7, y: at(0.28) }]);
      const f: Frame = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] };
      s.prism(GALVANIZED, up, f, -t, 0, nails.holes);
      for (const p of nails.heads) s.dome(ZINC, facing([p.x, t, p.y], "+y"), 0, 0, 4, 1.4);
      bent(s, GALVANIZED, frame([0, 0, 0]), [{ x: 0, y: 4 }, ...arc(4, 4, 4, 180, 270)], t, at(-0.36), at(0.36));
    },
  },
  {
    slug: "framing-angle", name: "Framing angle", category: "Connection hardware", component: "Angle", materials: STEEL_ONLY, tags: ["framing angle", "angle clip", "light gauge"],
    description: `A light folded angle with staggered nailing in both legs. ${GENERIC}`, origin: "The outer corner of the fold at its foot. One leg runs along +x at y = 0 and the other along −y at x = 0.", hosting: "free",
    params: [size("height", "Length", 5 * IN, 60, 500), size("leg", "Leg", 1.5 * IN, 28, 90)],
    body: [box(M.connectorPlate, 0, 1.6, "-leg", 0, 0, "height"), box(M.connectorPlate, 0, "leg", -1.6, 0, 0, "height")], plan: [0, "leg", "-leg", 0],
    draw: (s, n) => {
      s.quarterTurn();
      const [h, w, t] = [n("height"), n("leg"), 1.6];
      const k = Math.max(2, Math.min(8, Math.round(h / 32)));
      const holes = nailing(grid(w * 0.42, w * 0.76, 14, h - 22, 2, k, 8));
      sheet(s, GALVANIZED, facing([0, 0, 0], "+x"), rounded(4, 0, w, h, 1), t, holes);
      s.prism(GALVANIZED, rounded(4, 0, w, h, 1), { at: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }, -t, 0, holes.holes);
      for (const p of holes.heads) s.dome(ZINC, facing([p.x, t, p.y], "+y"), 0, 0, 4, 1.4);
      bent(s, GALVANIZED, frame([0, 0, 0]), [{ x: 0, y: 4 }, ...arc(4, 4, 4, 180, 270)], t, 0, h);
    },
  },
  {
    slug: "bolted-clip-angle", name: "Bolted steel clip angle", category: "Connection hardware", component: "Angle", materials: [M.steelA992], tags: ["clip angle", "shear tab", "rolled angle", "bolted"],
    description: `A hot-rolled angle with a filleted heel, bolted through both legs. ${GENERIC}`, origin: "The outer corner of the heel at its foot. One leg runs along +x at y = 0 and the other along −y at x = 0.", hosting: "free",
    params: [size("height", "Length", 8.5 * IN, 80, 600), size("leg", "Leg", 3.5 * IN, 60, 200), size("thickness", "Thickness", 0.375 * IN, 6, 25), size("bolt", "Bolt diameter", 0.75 * IN, 12, 30)],
    body: [box(M.steelA992, 0, "thickness", "-leg", 0, 0, "height"), box(M.steelA992, "thickness", "leg", "-thickness", 0, 0, "height")], plan: [0, "leg", "-leg", 0],
    draw: (s, n) => {
      s.quarterTurn();
      const [h, w, t, d] = [n("height"), n("leg"), n("thickness"), n("bolt")];
      if (w < t + d * 2.4) throw new Error("The leg is too narrow for its bolts.");
      const [r, toe] = [Math.min(10, t), Math.min(5, t * 0.6)];
      s.prism(STEEL, [{ x: 0, y: 0 }, { x: w, y: 0 }, ...arc(w - toe, t - toe, toe, 0, 90, 3), ...arc(t + r, t + r, r, 270, 180, 4), ...arc(t - toe, w - toe, toe, 0, 90, 3), { x: 0, y: w }], frame([0, 0, 0]), 0, h);
      const k = Math.max(2, Math.min(6, Math.round(h / 76)));
      const g = t + (w - t) * 0.58;
      for (let i = 0; i < k; i++) {
        const z = 32 + ((h - 64) * i) / (k - 1);
        boltHead(s, facing([t, g, z], "+x"), d);
        boltHead(s, facing([g, t, z], "+y"), d);
      }
    },
  },
  {
    slug: "hold-down", name: "Hold-down", category: "Connection hardware", component: "Hold-down", materials: STEEL_ONLY, tags: ["hold-down", "tie-down", "shear wall", "anchor"], featured: true,
    description: `A folded bracket screwed to an end post, with its anchor rod, load washer and nut. ${GENERIC}`,
    origin: "The bracket's back against the post at x = 0, at the top of the sill plate. The rod stands off along +x and runs down into the foundation.", hosting: "free", preview: { rod: 90 },
    params: [size("height", "Bracket height", 11 * IN, 150, 700), size("width", "Width", 2.5 * IN, 50, 110), size("bolt", "Anchor rod diameter", 0.625 * IN, 12, 32), each("rod", "Rod below the bracket", 10 * IN, 30, 1200)],
    body: [box(M.connectorPlate, 0, 3, "-width/2", "width/2", 0, "height"), box(M.connectorPlate, 0, "width", "-width/2", "width/2", 30, 40), box(M.connectorPlate, 0, "width", "-width/2", "-width/2 + 3", 0, "height*0.45"), box(M.connectorPlate, 0, "width", "width/2 - 3", "width/2", 0, "height*0.45"), post(M.connectorPlate, "width*0.55", 0, "bolt/2", "-rod", "40 + bolt*3")],
    plan: [0, "width", "-width/2", "width/2"],
    draw: (s, n) => {
      const [h, w, d, rod, t] = [n("height"), n("width"), n("bolt"), n("rod"), 3];
      const o = w / 2, x = w * 0.55;
      const rows = Math.max(3, Math.min(14, Math.round((h * 0.72) / 28)));
      s.prism(GALVANIZED, [{ x: -o + t, y: 0 }, { x: o - t, y: 0 }, { x: o - t, y: h - 12 }, { x: o - t - 12, y: h }, { x: -o + t + 12, y: h }, { x: -o + t, y: h - 12 }], facing([0, 0, 0], "+x"), 0, t);
      grid(-o * 0.42, o * 0.42, 62, h - 24, 2, rows, 6).forEach((p) => hex(s, facing([t, p.x, p.y], "+x"), 7, 0, 5));
      const wing = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: 52 }, { x: w * 0.4, y: h * 0.45 }, { x: 12, y: h - 14 }, { x: 0, y: h - 12 }];
      for (const y of [-o + t, o]) s.prism(GALVANIZED, wing, { at: [0, y, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }, 0, t);
      s.prism(GALVANIZED, rect(t, -o + t, w, o - t), frame([0, 0, 30]), 0, 10);
      s.prism(ZINC, rounded(x - d * 1.15, -d * 1.15, x + d * 1.15, d * 1.15, 3), frame([0, 0, 40]), 0, 6);
      nutOn(s, frame([x, 0, 46]), d, Math.max(d * 2, d * 3 - 6));
      thread(s, frame([x, 0, 0]), d, -20, 30);
      s.rod(ZINC, frame([x, 0, 0]), d / 2, -rod, -20, 14);
    },
  },
  {
    slug: "strap-tie", name: "Flat strap tie", category: "Connection hardware", component: "Strap", materials: STEEL_ONLY, tags: ["strap", "tie strap", "coil strap"], featured: true,
    description: `A flat strap with staggered nailing and a clear middle where it crosses the joint. ${GENERIC}`, origin: "The middle of its foot, its back at x = 0. It stands along +z.", hosting: "free", preview: { height: 320 },
    params: [each("height", "Length", 24 * IN, 200, 2400), size("width", "Width", 1.25 * IN, 28, 90)],
    body: [box(M.connectorPlate, 0, 1.6, "-width/2", "width/2", 0, "height")], plan: [0, 1.6, "-width/2", "width/2"],
    draw: (s, n) => {
      const [h, w] = [n("height"), n("width") / 2];
      const k = Math.max(2, Math.min(9, Math.floor((h / 2 - 60) / 24)));
      const run = h / 2 - 70;
      const pts = Array.from({ length: k }, (_, i) => i / Math.max(1, k - 1)).flatMap((t, i) => [{ x: i % 2 ? w * 0.42 : -w * 0.42, y: 18 + t * run }, { x: i % 2 ? w * 0.42 : -w * 0.42, y: h - 18 - t * run }]);
      sheet(s, GALVANIZED, facing([0, 0, 0], "+x"), rounded(-w, 0, w, h, 4, 2), 1.6, nailing(pts.sort((a, b) => a.y - b.y), 2.6, 3));
    },
  },
  {
    slug: "post-base", name: "Standoff post base", category: "Connection hardware", component: "Post base", materials: STEEL_ONLY, tags: ["post base", "standoff", "column base"], featured: true,
    description: `A post base that holds the wood clear of the concrete, with side plates bolted through the post. ${GENERIC}`,
    origin: "The middle of the base on top of the concrete. The post's underside is at the standoff height.", hosting: "floor",
    params: [size("width", "Post width", 5.5 * IN, 80, 310), size("depth", "Post depth", 5.5 * IN, 80, 310), size("standoff", "Standoff", 1 * IN, 15, 80), size("height", "Side plate height", 7 * IN, 90, 350), size("bolt", "Bolt diameter", 0.5 * IN, 10, 26)],
    body: [box(M.connectorPlate, "-width/2 + 6", "width/2 - 6", "-depth/2 + 6", "depth/2 - 6", 0, "standoff"), box(M.connectorPlate, "-width/2 + 12", "width/2 - 12", "-depth/2 - 4.8", "-depth/2", "standoff", "standoff + height"), box(M.connectorPlate, "-width/2 + 12", "width/2 - 12", "depth/2", "depth/2 + 4.8", "standoff", "standoff + height")],
    plan: ["-width/2 + 6", "width/2 - 6", "-depth/2 - 4.8", "depth/2 + 4.8"],
    draw: (s, n) => {
      const [w, d, z, h, b, t] = [n("width") / 2, n("depth") / 2, n("standoff"), n("height"), n("bolt"), 4.8];
      s.prism(GALVANIZED, rounded(-w + 6, -d + 6, w - 6, d - 6, 6), frame([0, 0, 0]), 0, 5);
      for (const x of [-1, 1]) s.box(GALVANIZED, [x * w * 0.55 - 3, -d + 16, 5], [x * w * 0.55 + 3, d - 16, z - 4]);
      // One plate folded up both sides of the post.
      const fold: Vec2[] = [{ x: -d - t, y: z + h * 0.1 }, ...arc(-d - t + 8, z - 4 + 8, 8, 180, 270), ...arc(d + t - 8, z - 4 + 8, 8, 270, 360), { x: d + t, y: z + h * 0.1 }];
      bent(s, GALVANIZED, frame([0, 0, 0], [0, 1, 0], [0, 0, 1]), fold, t, -w + 12, w - 12);
      const cheek = [{ x: -w + 12, y: z + h * 0.1 }, { x: w - 12, y: z + h * 0.1 }, { x: w - 12, y: z + h - 14 }, { x: w - 26, y: z + h }, { x: -w + 26, y: z + h }, { x: -w + 12, y: z + h - 14 }];
      for (const [y, to] of [[-d, "-y"], [d + t, "+y"]] as const) {
        s.prism(GALVANIZED, cheek, { at: [0, y, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }, 0, t, [circle(-w * 0.4, z + h * 0.3, 3), circle(w * 0.4, z + h * 0.88, 3)]);
        for (const k of [0.36, 0.74]) boltHead(s, facing([k < 0.5 ? w * 0.3 : -w * 0.3, to === "-y" ? -d - t : d + t, z + h * k], to), b);
      }
    },
  },
  {
    slug: "post-cap", name: "Post cap", category: "Connection hardware", component: "Post cap", materials: STEEL_ONLY, tags: ["post cap", "column cap", "beam saddle"], featured: true,
    description: `A cap that holds a beam in a saddle over a post, with plates down the post's sides. ${GENERIC}`, origin: "The middle of the post's top. The beam runs along x.", hosting: "free",
    params: [size("width", "Beam and post width", 5.5 * IN, 80, 310), size("length", "Saddle length", 11 * IN, 120, 500), size("height", "Saddle height", 6 * IN, 60, 300), size("drop", "Plate down the post", 5 * IN, 60, 300), size("bolt", "Bolt diameter", 0.625 * IN, 10, 26)],
    body: [box(M.connectorPlate, "-length/2", "length/2", "-width/2 - 4.8", "width/2 + 4.8", 0, 4.8), ...["-width/2 - 4.8", "width/2"].flatMap((y) => [box(M.connectorPlate, "-length/2", "length/2", y, `${y} + 4.8`, 4.8, "height"), box(M.connectorPlate, "-width/2 + 8", "width/2 - 8", y, `${y} + 4.8`, "-drop", 0)])],
    plan: ["-length/2", "length/2", "-width/2 - 4.8", "width/2 + 4.8"],
    draw: (s, n) => {
      const [w, l, h, drop, b, t] = [n("width") / 2, n("length") / 2, n("height"), n("drop"), n("bolt"), 4.8];
      const o = w + t;
      bent(s, GALVANIZED, frame([0, 0, 0], [0, 1, 0], [0, 0, 1]), [{ x: -o, y: 16 }, ...arc(-o + 8, 8, 8, 180, 270), ...arc(o - 8, 8, 8, 270, 360), { x: o, y: 16 }], t, -l, l);
      for (const [y, to] of [[-w, "-y"], [o, "+y"]] as const) {
        const f: Frame = { at: [0, y, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] };
        s.prism(GALVANIZED, [{ x: -l, y: 16 }, { x: l, y: 16 }, { x: l, y: h - 16 }, { x: l - 16, y: h }, { x: -l + 16, y: h }, { x: -l, y: h - 16 }], f, 0, t);
        s.prism(GALVANIZED, [{ x: -w + 20, y: -drop }, { x: w - 20, y: -drop }, { x: w - 8, y: -drop + 12 }, { x: w - 8, y: 9 }, { x: -w + 8, y: 9 }, { x: -w + 8, y: -drop + 12 }], f, 0.01, t - 0.01);
        const face = to === "-y" ? -o : o;
        for (const x of [-l * 0.62, l * 0.62]) boltHead(s, facing([x, face, h * 0.55], to), b);
        for (const x of [-w * 0.4, w * 0.4]) boltHead(s, facing([x, face, -drop * 0.55], to), b);
      }
    },
  },
  {
    slug: "anchor-rod", name: "Headed anchor rod", category: "Connection hardware", component: "Anchor", materials: STEEL_ONLY, tags: ["anchor rod", "anchor bolt", "threaded rod", "nut", "washer"], featured: true,
    description: `A straight anchor rod with a plate and nut cast in at its foot, and a washer, nut and thread above. ${GENERIC}`, origin: "The middle of the rod at the top of the concrete. The embedded length runs down.", hosting: "floor",
    params: [size("bolt", "Diameter", 0.75 * IN, 10, 60), each("embedment", "Length below the concrete", 12 * IN, 80, 1500), each("projection", "Projection", 4 * IN, 50, 400)],
    body: [post(M.connectorPlate, 0, 0, "bolt/2", "-embedment", "projection"), post(M.connectorPlate, 0, 0, "bolt*1.7", "-embedment + bolt", "-embedment + bolt + 9.5"), post(M.connectorPlate, 0, 0, "bolt*1.1", "projection*0.35", "projection*0.35 + bolt + 3")],
    plan: ["-bolt*1.1", "bolt*1.1", "-bolt*1.1", "bolt*1.1"],
    draw: (s, n) => {
      const [d, e, p] = [n("bolt"), n("embedment"), n("projection")];
      const f = frame([0, 0, 0]);
      hex(s, f, d, -e + d * 0.1, d * 0.86);
      s.prism(ZINC, rounded(-d * 1.5, -d * 1.5, d * 1.5, d * 1.5, 3), f, -e + d, -e + d + 9.5);
      thread(s, f, d, -e, -e + d * 0.1);
      s.rod(ZINC, f, d / 2, -e + d + 9.5, -d, 16);
      thread(s, f, d, -d, p * 0.35);
      nutOn(s, frame([0, 0, p * 0.35]), d, p * 0.65);
    },
  },
  {
    slug: "hooked-anchor-bolt", name: "Hooked anchor bolt", category: "Connection hardware", component: "Anchor", materials: STEEL_ONLY, tags: ["j-bolt", "anchor bolt", "sill anchor", "hook"],
    description: `A bent anchor bolt with its hook cast into the concrete and a washer and nut above. ${GENERIC}`, origin: "The middle of the bolt at the top of the concrete. The hook turns towards +x.", hosting: "floor",
    params: [size("bolt", "Diameter", 0.5 * IN, 8, 30), each("embedment", "Depth below the concrete", 7 * IN, 80, 600), each("projection", "Projection", 2.5 * IN, 40, 200), size("hook", "Hook length", 2 * IN, 35, 160)],
    body: [post(M.connectorPlate, 0, 0, "bolt/2", "-embedment", "projection"), box(M.connectorPlate, 0, "hook", "-bolt/2", "bolt/2", "-embedment", "-embedment + bolt"), post(M.connectorPlate, 0, 0, "bolt*1.1", "projection*0.55", "projection*0.55 + bolt")],
    plan: ["-bolt*1.1", "hook", "-bolt*1.1", "bolt*1.1"],
    draw: (s, n) => {
      const [d, e, p, k] = [n("bolt"), n("embedment"), n("projection"), n("hook")];
      const r = d * 1.6, low = -e + d / 2;
      const path: V3[] = [[0, 0, 0], ...arc(r, low + r, r, 180, 270, 7).map((q): V3 => [q.x, 0, q.y]), [Math.max(k, r + 2), 0, low]];
      s.pipe(ZINC, path, d / 2, 12);
      thread(s, frame([0, 0, 0]), d, 0, p * 0.55);
      nutOn(s, frame([0, 0, p * 0.55]), d, p * 0.45);
    },
  },
  {
    slug: "plate-washer-and-nut", name: "Plate washer and nut", category: "Connection hardware", component: "Washer", materials: STEEL_ONLY, tags: ["plate washer", "nut", "square washer"],
    description: `A square plate washer with a slotted hole, a round washer and a nut on a short length of rod. ${GENERIC}`, origin: "The middle of the plate's underside.", hosting: "free",
    params: [size("plate", "Plate size", 3 * IN, 40, 160), size("thickness", "Plate thickness", 0.229 * IN, 3, 20), size("bolt", "Rod diameter", 0.625 * IN, 10, 32)],
    body: [box(M.connectorPlate, "-plate/2", "plate/2", "-plate/2", "plate/2", 0, "thickness"), post(M.connectorPlate, 0, 0, "bolt*1.1", "thickness", "thickness + bolt + 3"), post(M.connectorPlate, 0, 0, "bolt/2", "thickness", "thickness + bolt*2")], plan: ["-plate/2", "plate/2", "-plate/2", "plate/2"],
    draw: (s, n) => {
      const [a, t, d] = [n("plate") / 2, n("thickness"), n("bolt")];
      if (a < d * 1.6) throw new Error("The plate is too small for its rod.");
      s.prism(ZINC, rounded(-a, -a, a, a, 4), frame([0, 0, 0]), 0, t, [rounded(-Math.min(a * 0.72, d * 1.35), -d * 0.56, Math.min(a * 0.72, d * 1.35), d * 0.56, d * 0.55, 5)]);
      thread(s, frame([0, 0, 0]), d, 0, t);
      nutOn(s, frame([0, 0, t]), d, d * 2);
    },
  },
];
