// SPDX-License-Identifier: Apache-2.0
import type { Vec2 } from "@permitzip/bim-kernel";
import { box, each, LEVEL_ORIGIN, M, size, type Piece } from "./piece";
import { circle, frame, rect, rounded, vcross, type Paint, type Sculpture, type V3 } from "./sculpt";
import { bent, facing, fillet, ZINC } from "./stock";

/**
 * Cold-formed steel framing: lipped studs and joists, track, furring channel, strap and clips. These are drawn from the
 * section's own sizes: the sheet keeps its thickness, the bends keep their radius and the punched slots keep their shape at
 * any length. The defaults are round illustrative sizes. None is a maker's section and none carries a rating.
 */

const SHEET: Paint = { name: "cold_formed_sheet", color: "#b9c0c5", roughness: 0.46, metalness: 0.5, finish: M.coldFormedSteel };
const CF = [M.coldFormedSteel];

interface Section {
  readonly web: number;
  readonly flange: number;
  /** 0 for track, whose flanges have no lip. */
  readonly lip: number;
  readonly t: number;
  /** Punched slots along the web, every this far, or 0 for none. */
  readonly slots?: number;
}

const slot = (x: number, y: number): Vec2[] => rounded(x - 51, y - 19, x + 51, y + 19, 18.4, 4);

/**
 * A length of lipped or plain section. In its own terms the web is `web` deep along D, the flanges reach from it along −W,
 * and it runs along W × D. The web is its own plate so slots can go through it; the flanges and lips are one bent strip each.
 */
function section(s: Sculpture, at: V3, W: V3, D: V3, length: number, o: Section): void {
  const { web, flange, lip, t } = o, ro = 3 * t;
  if (web < 4 * ro + 10 || flange < 4 * ro || (lip > 0 && lip < 2 * ro)) throw new Error("The bends don't fit the section.");
  const sf = frame(at, W, D);
  const wf = frame(at, vcross(W, D), D);
  const low = fillet([...(lip > 0 ? [{ x: -flange, y: lip }] : []), { x: -flange, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 2 * ro }], ro);
  // The upper flange is the lower one turned over, taken the other way round so the sheet stays on its inside.
  const high = low.map((p) => ({ x: p.x, y: web - p.y })).reverse();
  bent(s, SHEET, sf, low, t, 0, length);
  bent(s, SHEET, sf, high, t, 0, length);
  // The first slot is 12 in. from the end, and the rest follow at the spacing while one still clears the far end.
  const centres: number[] = [];
  if (o.slots && web - 4 * ro > 44) for (let x = 305; x <= length - 305 + 1e-6 && centres.length < 40; x += Math.max(o.slots, 120)) centres.push(x);
  const holes = centres.map((x) => slot(x, web / 2));
  s.prism(SHEET, rect(0, 2 * ro, length, web - 2 * ro), wf, 0, t, holes);
}

const screw = (s: Sculpture, at: V3, toward: Parameters<typeof facing>[1], r = 3.6): void => s.dome(ZINC, facing(at, toward), 0, 0, r, 1.8, 8);

/** A sheet plate in a frame's x and y, with round holes through it. */
const plate = (s: Sculpture, at: V3, x: V3, y: V3, outline: readonly Vec2[], t: number, holes: readonly (readonly Vec2[])[] = []): void => s.prism(SHEET, outline, frame(at, x, y), 0, t, holes);

const SECTION_PARAMS = (web: number, flange: number, lip: number, t: number) => [
  size("web", "Web depth", web, 38, 400), size("flange", "Flange width", flange, 25, 100), ...(lip > 0 ? [size("lip", "Lip", lip, 6, 30)] : []), size("thickness", "Sheet thickness", t, 0.45, 3.4),
];

/** The plain body of a section that opens toward −y and stands on its lower flange. */
const sectionBody = (lipped: boolean) => [
  box(M.coldFormedSteel, 0, "length", "-thickness", 0, 0, "web"),
  box(M.coldFormedSteel, 0, "length", "-flange", "-thickness", 0, "thickness"),
  box(M.coldFormedSteel, 0, "length", "-flange", "-thickness", "web - thickness", "web"),
  ...(lipped ? [box(M.coldFormedSteel, 0, "length", "-flange", "-flange + thickness", "thickness", "lip"), box(M.coldFormedSteel, 0, "length", "-flange", "-flange + thickness", "web - lip", "web - thickness")] : []),
];
const SECTION_ORIGIN = "The left end of the section, on the outside face of its web. The flanges open toward −y, the web stands up along +z, and it runs along +x.";

// A wall bay's own sizes.
const TRACK_FLANGE = 31.75;
const TRACK_CLEAR = 0.8;

export const COLD_FORMED_PIECES: readonly Piece[] = [
  {
    slug: "cfs-stud", name: "Lipped C stud", category: "Cold-formed steel", component: "Stud", materials: CF, tags: ["cold-formed", "c-section", "stud", "lipped channel", "punchout", "light-gauge steel"], featured: true,
    description: "A lipped C section with rounded bends and a slot punched through the web every so far along it. Its sheet keeps its thickness and its slots their shape at any length.",
    origin: SECTION_ORIGIN, hosting: "free", preview: { length: 700 },
    params: [each("length", "Length", 8 * 12 * 25.4, 150, 9000), ...SECTION_PARAMS(88.9, 41.3, 12.7, 0.88), size("punch_pitch", "Slot spacing", 610, 300, 2000)],
    body: sectionBody(true), plan: [0, "length", "-flange", 0],
    draw: (s, n) => section(s, [0, 0, 0], [0, 1, 0], [0, 0, 1], n("length"), { web: n("web"), flange: n("flange"), lip: n("lip"), t: n("thickness"), slots: n("punch_pitch") }),
  },
  {
    slug: "cfs-track", name: "Track", category: "Cold-formed steel", component: "Track", materials: CF, tags: ["cold-formed", "track", "u-channel", "runner", "plain flange", "light-gauge steel"],
    description: "A U-shaped track with plain flanges and no lips, wide enough for a stud to stand in.",
    origin: SECTION_ORIGIN, hosting: "free", preview: { length: 700 },
    params: [each("length", "Length", 8 * 12 * 25.4, 150, 9000), ...SECTION_PARAMS(92.1, TRACK_FLANGE, 0, 0.88)],
    body: sectionBody(false), plan: [0, "length", "-flange", 0],
    draw: (s, n) => section(s, [0, 0, 0], [0, 1, 0], [0, 0, 1], n("length"), { web: n("web"), flange: n("flange"), lip: 0, t: n("thickness") }),
  },
  {
    slug: "cfs-joist", name: "Lipped C joist with bearing stiffener", category: "Cold-formed steel", component: "Joist", materials: CF, tags: ["cold-formed", "joist", "floor joist", "c-section", "web stiffener", "light-gauge steel"],
    description: "A deep lipped C section with slots through its web and a short plate screwed inside the web at one end, where it bears.",
    origin: SECTION_ORIGIN, hosting: "free", preview: { length: 900 },
    params: [each("length", "Length", 12 * 12 * 25.4, 450, 9000), ...SECTION_PARAMS(254, 41.3, 12.7, 1.12), size("punch_pitch", "Slot spacing", 610, 300, 2000)],
    body: sectionBody(true), plan: [0, "length", "-flange", 0],
    draw: (s, n) => {
      const [l, web, t] = [n("length"), n("web"), n("thickness")], ro = 3 * t;
      section(s, [0, 0, 0], [0, 1, 0], [0, 0, 1], l, { web, flange: n("flange"), lip: n("lip"), t, slots: n("punch_pitch") });
      // The stiffener sits on the inside face of the web, clear of the slots.
      if (l < 450) return;
      plate(s, [0, -t, 0], [1, 0, 0], [0, 0, 1], rect(8, 2 * ro + 4, 8 + 152, web - 2 * ro - 4), t);
      for (const x of [26, 8 + 152 - 18]) for (const z of [web * 0.3, web * 0.7]) screw(s, [x, -2 * t, z], "-y");
    },
  },
  {
    slug: "cfs-hat-channel", name: "Hat furring channel", category: "Cold-formed steel", component: "Furring", materials: CF, tags: ["cold-formed", "hat channel", "furring", "omega", "light-gauge steel"],
    description: "A shallow hat section: a narrow crown, two rounded legs and a foot turned out at each side.",
    origin: "The left end, centred on the crown, with the feet at z = 0. It runs along +x.", hosting: "free", preview: { length: 700 },
    params: [each("length", "Length", 12 * 12 * 25.4, 150, 9000), size("crown", "Crown width", 25.4, 12, 80), size("height", "Height", 22.2, 10, 60), size("foot", "Foot width", 22.2, 10, 60), size("thickness", "Sheet thickness", 0.76, 0.45, 2)],
    body: [
      box(M.coldFormedSteel, 0, "length", "-crown/2 - thickness", "crown/2 + thickness", "height", "height + thickness"),
      box(M.coldFormedSteel, 0, "length", "-crown/2 - thickness", "-crown/2", 0, "height"),
      box(M.coldFormedSteel, 0, "length", "crown/2", "crown/2 + thickness", 0, "height"),
      box(M.coldFormedSteel, 0, "length", "-crown/2 - foot", "-crown/2 - thickness", 0, "thickness"),
      box(M.coldFormedSteel, 0, "length", "crown/2 + thickness", "crown/2 + foot", 0, "thickness"),
    ],
    plan: [0, "length", "-crown/2 - foot", "crown/2 + foot"],
    draw: (s, n) => {
      const [l, c, h, foot, t] = [n("length"), n("crown"), n("height"), n("foot"), n("thickness")];
      if (h < 6 * t || c < 6 * t || foot < 4 * t) throw new Error("The bends don't fit the channel.");
      const path = fillet([{ x: -c / 2 - foot, y: 0 }, { x: -c / 2, y: 0 }, { x: -c / 2, y: h }, { x: c / 2, y: h }, { x: c / 2, y: 0 }, { x: c / 2 + foot, y: 0 }], 2.5 * t, 3);
      bent(s, SHEET, frame([0, 0, 0], [0, 1, 0], [0, 0, 1]), path, t, 0, l);
    },
  },
  {
    slug: "cfs-strap", name: "Flat strap with screws", category: "Cold-formed steel", component: "Strap", materials: CF, tags: ["cold-formed", "strap", "flat strap", "bridging", "bracing", "light-gauge steel"],
    description: "A flat sheet strap with a pair of holes at each end, one of each pair filled with a screw.",
    origin: LEVEL_ORIGIN, hosting: "free", preview: { length: 400 },
    params: [each("length", "Length", 48 * 25.4, 120, 6000), size("width", "Width", 38.1, 19, 150), size("thickness", "Sheet thickness", 0.88, 0.45, 2.5)],
    body: [box(M.coldFormedSteel, 0, "length", "-width/2", "width/2", 0, "thickness")], plan: [0, "length", "-width/2", "width/2"],
    draw: (s, n) => {
      const [l, w, t] = [n("length"), n("width"), n("thickness")];
      if (l < 110 || w < 15) throw new Error("The strap is too short for its holes.");
      const at = [11, 29, l - 29, l - 11];
      plate(s, [0, 0, 0], [1, 0, 0], [0, 1, 0], rect(0, -w / 2, l, w / 2), t, at.map((x) => circle(x, 0, 2.6, 10)));
      for (const x of [11, l - 11]) screw(s, [x, 0, t], "+z");
    },
  },
  {
    slug: "cfs-clip-angle", name: "Cold-formed clip angle", category: "Cold-formed steel", component: "Clip", materials: CF, tags: ["cold-formed", "clip angle", "l-angle", "connection", "screw", "light-gauge steel"],
    description: "A short angle of sheet with two screw holes in each leg and a screw in one hole of each.",
    origin: "The heel of the angle at its left end. The flat leg runs along +y and the upright leg rises along +z.", hosting: "free", preview: {},
    params: [each("length", "Length", 4 * 25.4, 50, 300), size("leg_a", "Flat leg", 50.8, 25, 150), size("leg_b", "Upright leg", 63.5, 25, 200), size("thickness", "Sheet thickness", 1.37, 0.7, 3.4)],
    body: [box(M.coldFormedSteel, 0, "length", 0, "leg_a", 0, "thickness"), box(M.coldFormedSteel, 0, "length", 0, "thickness", "thickness", "leg_b")], plan: [0, "length", 0, "leg_a"],
    draw: (s, n) => {
      const [l, a, b, t] = [n("length"), n("leg_a"), n("leg_b"), n("thickness")];
      if (l < 40 || a < 25 || b < 25) throw new Error("The clip is too small for its holes.");
      const xs = [l * 0.3, l * 0.7];
      plate(s, [0, 0, 0], [1, 0, 0], [0, 1, 0], rect(0, 0, l, a), t, xs.map((x) => circle(x, a * 0.6, 2.6, 10)));
      plate(s, [0, t, 0], [1, 0, 0], [0, 0, 1], rect(0, t, l, b), t, xs.map((x) => circle(x, b * 0.62, 2.6, 10)));
      screw(s, [xs[0] ?? 0, a * 0.6, t], "+z");
      screw(s, [xs[1] ?? 0, t, b * 0.62], "+y");
    },
  },
  {
    slug: "cfs-wall-bay", name: "Cold-formed wall bay", category: "Cold-formed steel", component: "Wall", materials: CF, tags: ["cold-formed", "wall framing", "stud bay", "track", "bridging strap", "screws", "light-gauge steel"], featured: true,
    description: "Two studs standing in a bottom and a top track, each screwed through the track flange on both faces, with a flat strap across them at mid height.",
    origin: "The left end of the bottom track, on the face it shares with the track's outer flange. The bay runs along +x and stands up along +z.", hosting: "floor", preview: { height: 900 },
    params: [each("height", "Height", 8 * 12 * 25.4, 450, 6000), size("spacing", "Stud spacing", 16 * 25.4, 200, 610), ...SECTION_PARAMS(88.9, 41.3, 12.7, 0.88)],
    body: (() => {
      const track = "(web + 0.8 + 2*thickness)", at = "(thickness + 0.4)", end = "(spacing + 80)";
      const stud = (xs: string): ReturnType<typeof box>[] => [
        box(M.coldFormedSteel, `${xs} - thickness`, xs, at, `${at} + web`, "thickness", "height - thickness"),
        box(M.coldFormedSteel, `${xs} - flange`, `${xs} - thickness`, at, `${at} + thickness`, "thickness", "height - thickness"),
        box(M.coldFormedSteel, `${xs} - flange`, `${xs} - thickness`, `${at} + web - thickness`, `${at} + web`, "thickness", "height - thickness"),
        box(M.coldFormedSteel, `${xs} - flange`, `${xs} - flange + thickness`, `${at} + thickness`, `${at} + lip`, "thickness", "height - thickness"),
        box(M.coldFormedSteel, `${xs} - flange`, `${xs} - flange + thickness`, `${at} + web - lip`, `${at} + web - thickness`, "thickness", "height - thickness"),
      ];
      return [
        box(M.coldFormedSteel, 0, end, 0, track, 0, "thickness"),
        box(M.coldFormedSteel, 0, end, 0, "thickness", "thickness", `${TRACK_FLANGE}`), box(M.coldFormedSteel, 0, end, `${track} - thickness`, track, "thickness", `${TRACK_FLANGE}`),
        box(M.coldFormedSteel, 0, end, 0, track, "height - thickness", "height"),
        box(M.coldFormedSteel, 0, end, 0, "thickness", `height - ${TRACK_FLANGE}`, "height - thickness"), box(M.coldFormedSteel, 0, end, `${track} - thickness`, track, `height - ${TRACK_FLANGE}`, "height - thickness"),
        ...stud("40"), ...stud("40 + spacing"),
        box(M.coldFormedSteel, 0, end, "0.4", "thickness + 0.4", "height/2 - 19", "height/2 + 19"),
      ];
    })(),
    plan: [0, "spacing + 80", 0, "web + 0.8 + 2*thickness"],
    draw: (s, n) => {
      const [h, sp, web, fl, lip, t] = [n("height"), n("spacing"), n("web"), n("flange"), n("lip"), n("thickness")];
      const track = web + TRACK_CLEAR + 2 * t, y0 = t + TRACK_CLEAR / 2, end = sp + 80, xs = [40, 40 + sp];
      if (h < 2 * TRACK_FLANGE + 150 || fl + 4 > sp) throw new Error("The studs don't fit between the tracks.");
      // The tracks: a web lying flat with a flange up (or down) on each face.
      section(s, [0, 0, 0], [0, 0, -1], [0, 1, 0], end, { web: track, flange: TRACK_FLANGE, lip: 0, t });
      section(s, [0, track, h], [0, 0, 1], [0, -1, 0], end, { web: track, flange: TRACK_FLANGE, lip: 0, t });
      // Track and strap both span [0, end]. Centre each head on their overlap
      // with the flange, even if a wide first flange projects beyond the track.
      const screwX = (x: number) => (Math.max(0, x - fl) + Math.min(end, x)) / 2;
      for (const x of xs) {
        section(s, [x, y0, t], [1, 0, 0], [0, 1, 0], h - 2 * t, { web, flange: fl, lip, t, slots: 610 });
        // Each stud's flanges are screwed through the track flange on both faces, at the bottom and the top.
        for (const [y, toward] of [[0, "-y"], [track, "+y"]] as const) for (const z of [14, h - 14]) screw(s, [screwX(x), y, z], toward);
      }
      // A strap across both studs at mid height, with a screw into each.
      plate(s, [0, y0, h / 2 - 19], [1, 0, 0], [0, 0, 1], rect(0, 0, end, 38), t);
      for (const x of xs) screw(s, [screwX(x), y0 - t, h / 2], "-y");
    },
  },
];
