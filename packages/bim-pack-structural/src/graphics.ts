import { beamPlanKey, columnPlanKey, columnStartLevel, foundationPlanKey, slabPlanKey } from "./plan-keys";
import { METAL_DECK_CLASS } from "./catalog";
import { rectangularTube } from "./hss-designation";
import { componentPlanOutline, columnSectionHolePlan, columnSectionPlan, memberSectionOutline, sectionOutlineBox, type BimElement, type ClassPlanGraphicsRow, type PlanGraphic, type PlanGraphicsContext, type Vec2 } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import { sectionNameOf, steelSectionOf } from "./frame";
import { drawnFootingThicknessMm, footingPlanFootprint, pedestalHeightMm, pedestalIsRound, pedestalOutline, precastBlockoutsOf, precastSectionOf } from "./bodies";
import { blockedOutPlanOutline, keptAlong } from "./blockouts";

/**
 * Structural framing, column, footing, and one-way deck plan graphics
 * (`kernel.class_plan_graphics`):
 * - Steel columns (`struct.column_steel`): crisp AISC wide-flange I-section
 *   filled solid in plan, rotated to `placement.rotationDeg`.
 * - Steel beams (`struct.beam_steel`): NCS framing-plan heavy centerline with
 *   short end setbacks at columns, optional fine-detail flange lines, and moment ends.
 * - Precast concrete beams (`struct.beam_precast`): the member's outline at
 *   its widest (a double tee's flange, an inverted tee's ledges), web faces
 *   thin, double-tee stems dashed below the flange the way precast framing
 *   plans draw them, and a mark + designation tag along the member. A
 *   blockout (`struct.blockouts`) notches the outline, and a stem or web
 *   face it cuts stops at the notch.
 * - Footings (`struct.footing_pad`, and any other `struct.footing` with a
 *   body): NCS dashed footing outline below grade at the footing's size and
 *   turn.
 * - One-way floor & roof decks (`struct.floor_deck`, `struct.roof_deck`):
 *   slab perimeter + holes.
 * What each one prints about itself is its key (`plan-keys.ts`).
 */


const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });

function rotPoint(c: Vec2, dx: number, dy: number, cos: number, sin: number): Vec2 {
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

function rectPoly(c: Vec2, x0: number, x1: number, y0: number, y1: number, cos: number, sin: number): readonly Vec2[] {
  return [rotPoint(c, x0, y0, cos, sin), rotPoint(c, x1, y0, cos, sin), rotPoint(c, x1, y1, cos, sin), rotPoint(c, x0, y1, cos, sin)];
}

function textVal(el: BimElement, key: string): string | null {
  if (el.kind === "load_point") return null;
  const vals = "values" in el ? el.values : undefined;
  const v = vals?.[key];
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function uprightDeg(rad: number): number {
  let deg = (rad * 180) / Math.PI;
  while (deg > 90) deg -= 180;
  while (deg <= -90) deg += 180;
  return deg;
}

export const STEEL_COLUMN_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.column_steel",
  planKey: columnPlanKey,
  // A piece above a splice is named on the floor it starts at, however far above that floor and its plan's cut the splice is.
  onLevels: (el, elements) => { const start = columnStartLevel(elements, el); return start === null ? [] : [start]; },
  label: "Steel column section",
  planGraphics(el, ctx) {
    if (el.kind !== "column") return null;
    const c = el.position;
    const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const secName = sectionNameOf(ctx.elements, el);
    const sec = steelSectionOf(ctx.elements, el);
    const tube = rectangularTube(secName);
    const dMm = sec ? to(sec.depth, "mm") : tube?.depthMm ?? el.size.y;
    const bfMm = sec ? to(sec.flangeWidth, "mm") : tube?.widthMm ?? el.size.x;
    // Keep thin flanges legible at 1/8" and 3/16" framing scales while staying inside the column footprint.
    const tfMm = Math.min(dMm * 0.24, Math.max(sec ? to(sec.flangeThickness, "mm") : 18, 22));
    const twMm = Math.min(bfMm * 0.22, Math.max(sec ? to(sec.webThickness, "mm") : 14, 18));
    const hx = bfMm / 2;
    const hy = dMm / 2;
    // A column with its own outline (from an IFC file) is cut as that outline, whatever section it names.
    const own = columnSectionPlan(el);
    const hole = own && columnSectionHolePlan(el);
    const ownBox = own ? sectionOutlineBox(memberSectionOutline(el) ?? []) : null;
    const out: PlanGraphic[] = own && ownBox
      ? [
        { form: "polyline", points: rectPoly(c, ownBox.minX - 12, ownBox.maxX + 12, ownBox.minY - 12, ownBox.maxY + 12, cos, sin), closed: true, pen: "none", fill: "#ffffff" },
        { form: "polyline", points: own, closed: true, pen: "cut", fill: "#222222" },
        // A hollow column's void is the sheet showing through, outlined as the cut is.
        ...(hole ? [{ form: "polyline" as const, points: hole, closed: true, pen: "cut" as const, fill: "#ffffff" }] : []),
      ]
      : tube ? [
        { form: "polyline", points: rectPoly(c, -hx, hx, -hy, hy, cos, sin), closed: true, pen: "cut", fill: "#222222" },
        { form: "polyline", points: rectPoly(c, -hx + tube.wallMm, hx - tube.wallMm, -hy + tube.wallMm, hy - tube.wallMm, cos, sin), closed: true, pen: "cut", fill: "#ffffff" },
      ] : [
        // White background mask under the column section so grid lines break cleanly behind the steel profile.
        { form: "polyline", points: rectPoly(c, -hx - 12, hx + 12, -hy - 12, hy + 12, cos, sin), closed: true, pen: "none", fill: "#ffffff" },
        // Wide-flange I-section: top flange, web, bottom flange filled solid dark steel.
        { form: "polyline", points: rectPoly(c, -hx, hx, hy - tfMm, hy, cos, sin), closed: true, pen: "cut", fill: "#222222" },
        { form: "polyline", points: rectPoly(c, -twMm / 2, twMm / 2, -hy + tfMm, hy - tfMm, cos, sin), closed: true, pen: "cut", fill: "#222222" },
        { form: "polyline", points: rectPoly(c, -hx, hx, -hy, -hy + tfMm, cos, sin), closed: true, pen: "cut", fill: "#222222" },
      ];
    return out;
  },
};

/** Length of the moment symbol along the beam, paper mm. */
export const MOMENT_SYMBOL_PAPER_MM = 2.4;

const elementValue = (el: BimElement, key: string): unknown => (el as { readonly values?: Readonly<Record<string, unknown>> }).values?.[key];

/** Filled triangle: its base sits on the beam end, its point runs `size` model mm inward along the beam (`inward`, a unit vector). */
export function momentTriangle(end: Vec2, inward: Vec2, size: number, _which: "start" | "end"): PlanGraphic {
  const n = { x: -inward.y, y: inward.x };
  const half = size * 0.5;
  return { form: "polyline", points: [add(end, mul(n, half)), add(end, mul(n, -half)), add(end, mul(inward, size))], closed: true, pen: "thin", fill: "#000000" };
}

export const STEEL_BEAM_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.beam_steel",
  planKey: beamPlanKey,
  label: "Steel beam framing",
  planGraphics(el, ctx) {
    if (el.kind !== "beam") return null;
    const dx = el.end.x - el.start.x;
    const dy = el.end.y - el.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 10) return null;
    const u = { x: dx / len, y: dy / len };
    const n = { x: -u.y, y: u.x };
    // Standard structural framing stick setback (~7" from column center) when span is long enough.
    const setback = len > 1200 ? Math.min(200, len * 0.08) : 0;
    const a = add(el.start, mul(u, setback));
    const b = add(el.end, mul(u, -setback));
    const sec = steelSectionOf(ctx.elements, el);
    const out: PlanGraphic[] = [{ form: "line", a, b, pen: "wide" }];
    if (ctx.detail === "fine") {
      // Its own outline's sides (from an IFC file, maybe off the line), else the named section's flange.
      const own = memberSectionOutline(el);
      const box = own ? sectionOutlineBox(own) : null;
      // Unknown widths retain the framing stick and label only.
      const halfBf = sec ? to(sec.flangeWidth, "mm") / 2 : null;
      const sides = box ? [box.maxX, box.minX] : halfBf === null ? [] : [halfBf, -halfBf];
      for (const side of sides) {
        out.push({ form: "line", a: add(a, mul(n, side)), b: add(b, mul(n, side)), pen: "thin", dash: "dashed" });
      }
    }
    // A moment end the engineer classified draws the filled triangle against its column, sized on paper so it scales with the sheet.
    // Only an explicit "moment" draws; a shear end, an unset end and a beam that merely meets a column draw nothing.
    for (const [which, key, at, dir] of [["start", "struct.connection_start", a, u], ["end", "struct.connection_end", b, mul(u, -1)]] as const) {
      if (elementValue(el, key) !== "moment") continue;
      out.push(momentTriangle(at, dir, MOMENT_SYMBOL_PAPER_MM * ctx.scale, which));
    }
    return out;
  },
};

export const PRECAST_BEAM_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.beam_precast",
  label: "Precast beam framing",
  planGraphics(el, ctx) {
    if (el.kind !== "beam" || memberSectionOutline(el)) return null;
    const sec = precastSectionOf(ctx.elements, el);
    if (!sec || sec.member !== "beam") return null;
    const dx = el.end.x - el.start.x;
    const dy = el.end.y - el.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 10) return null;
    const u = { x: dx / len, y: dy / len };
    const n = { x: -u.y, y: u.x };
    const across = (s: number, along: Vec2): Vec2 => add(along, mul(n, s));
    const line = (s: number): readonly [Vec2, Vec2] => [across(s, el.start), across(s, el.end)];
    const xs = sec.profile.map((p) => p.x);
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    const blockouts = precastBlockoutsOf(el, sec);
    const at = (s: number, x: number): Vec2 => across(x, add(el.start, mul(u, s)));
    const outline = blockouts ? blockedOutPlanOutline(sec.profile, blockouts, len).map((q) => at(q.s, q.x)) : [across(lo, el.start), across(hi, el.start), across(hi, el.end), across(lo, el.end)];
    const out: PlanGraphic[] = [{ form: "polyline", points: outline, closed: true, pen: "medium" }];
    /** A line along the member at `f` across it, where it is still there (a blockout cuts it short). */
    const lineAlong = (f: number, pen: { readonly pen: "thin"; readonly dash?: "hidden" }) => {
      if (!blockouts) {
        const [a, b] = line(f);
        out.push({ form: "line", a, b, ...pen });
        return;
      }
      for (const [s0, s1] of keptAlong(sec.profile, blockouts, len, f)) out.push({ form: "line", a: at(s0, f), b: at(s1, f), ...pen });
    };
    if (sec.family === "double_tee" && sec.stemSpacing && sec.stemWidthBottom) {
      // Stems hang below the flange: hidden lines at each stem's bottom faces (fine), or its centreline.
      const c = to(sec.stemSpacing, "mm") / 2;
      const hb = to(sec.stemWidthBottom, "mm") / 2;
      for (const centre of [-c, c]) {
        const faces = ctx.detail === "coarse" ? [centre] : [centre - hb, centre + hb];
        for (const f of faces) lineAlong(f, { pen: "thin", dash: "hidden" });
      }
    } else if ((sec.family === "inverted_tee" || sec.family === "l_beam") && sec.webWidth) {
      // The web rises above the ledges: its faces are seen from above, the ledge tops between them and the outline.
      const hw = to(sec.webWidth, "mm") / 2;
      for (const f of [-hw, hw]) {
        if (Math.abs(f - lo) < 1 || Math.abs(f - hi) < 1) continue;
        lineAlong(f, { pen: "thin" });
      }
    }
    const mark = textVal(el, "mark");
    const text = mark ? `${mark} ${sec.label}` : sec.label;
    if (len > 1000) {
      const mid = { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2 };
      out.push({ form: "tag_place", at: mid, rotationDeg: uprightDeg(Math.atan2(dy, dx)), ref: "centerline_mid", text, heightMm: 2.0, anchor: "middle", bold: true });
    }
    return out;
  },
};

/**
 * A footing's dashed below-grade outline at its plan size and turn. A strip that butts to pads
 * draws the footprint its body has (`footingPlanFootprint`), so plan, 3D, sections and takeoff show the same concrete.
 */
function footingPlanGraphics(el: BimElement, ctx: PlanGraphicsContext): PlanGraphic[] | null {
  if (el.kind !== "component") return null;
  const footprint = footingPlanFootprint(ctx.elements, el);
  if (!footprint) return null;
  const points = [...footprint.outlines.flat(), ...footprint.edges.flat()];
  if (points.length === 0) return null;
  const out: PlanGraphic[] = [
    // Below-grade spread footing perimeter in dashed medium linework.
    ...footprint.outlines.map((outline): PlanGraphic => ({ form: "polyline", points: outline, closed: true, pen: "medium", dash: "hidden" })),
    ...footprint.edges.map(([a, b]): PlanGraphic => ({ form: "line", a, b, pen: "medium", dash: "hidden" })),
  ];
  return out;
}

export const PAD_FOOTING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.footing_pad",
  planKey: foundationPlanKey,
  label: "Pad footing",
  planGraphics: footingPlanGraphics,
};

/**
 * Every other footing (strip, combined, imported of any predefined type) that
 * has a body draws the pad's outline. One with no stated thickness has no body,
 * so it draws nothing in plan, as before.
 */
export const FOOTING_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.footing",
  planKey: (el, ctx) => (drawnFootingThicknessMm(ctx.elements, el) === null ? null : foundationPlanKey(el, ctx)),
  label: "Footing",
  planGraphics: (el, ctx) => (drawnFootingThicknessMm(ctx.elements, el) === null ? null : footingPlanGraphics(el, ctx)),
};

const PILE_CAP_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  ...PAD_FOOTING_PLAN_GRAPHICS,
  classId: "struct.pile_cap",
  label: "Pile cap",
};

const PILE_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.pile",
  planKey: foundationPlanKey,
  label: "Pile",
  planGraphics(el) {
    if (el.kind !== "component" || !(el.size.x > 0)) return null;
    return [{ form: "arc", center: el.position, radiusMm: el.size.x / 2, startDeg: 0, sweepDeg: 360, pen: "medium" }];
  },
};

/** A pedestal in plan: a solid outline (it stands above the footing's hidden one) with its mark and size. One with no stated height draws nothing, as it has no body. */
const PEDESTAL_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.pedestal",
  planKey: (el, ctx) => (pedestalHeightMm(ctx.elements, el) === null ? null : foundationPlanKey(el, ctx)),
  label: "Foundation pedestal",
  planGraphics(el, ctx) {
    if (el.kind !== "component" || pedestalHeightMm(ctx.elements, el) === null) return null;
    const outline = pedestalOutline(ctx.elements, el);
    if (!outline) return null;
    return [pedestalIsRound(ctx.elements, el) ? { form: "arc", center: el.position, radiusMm: el.size.x / 2, startDeg: 0, sweepDeg: 360, pen: "medium" } : { form: "polyline", points: outline, closed: true, pen: "medium" }];
  },
};

function deckPlanGraphics(el: BimElement, ctx: PlanGraphicsContext): PlanGraphic[] | null {
  if (el.kind !== "slab" || el.outline.length < 3 || ctx.discipline !== "structure") return null;
  const holes = el.placement?.kind === "area" ? (el.placement.holes ?? []) : [];
  return [el.outline, ...holes.filter((h) => h.length >= 3)].map((points): PlanGraphic => ({ form: "polyline", points, closed: true, pen: "thin" }));
}

export const FLOOR_DECK_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.floor_deck",
  planKey: slabPlanKey,
  planKeyDiscipline: "structure",
  label: "Structural floor deck",
  planGraphics: deckPlanGraphics,
};

export const ROOF_DECK_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "struct.roof_deck",
  planKey: slabPlanKey,
  planKeyDiscipline: "structure",
  label: "Structural roof deck",
  planGraphics: deckPlanGraphics,
};

export const METAL_DECK_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: METAL_DECK_CLASS,
  planKey: slabPlanKey,
  planKeyDiscipline: "structure",
  label: "Metal deck",
  planGraphics: deckPlanGraphics,
};

/** A slab keeps the plan's own drawing of it; a structural plan adds its note. */
const SLAB_PLAN_GRAPHICS: ClassPlanGraphicsRow = { classId: "arch.slab", label: "Slab note", planKey: slabPlanKey, planKeyDiscipline: "structure", planGraphics: () => null };

export const STRUCTURAL_PLAN_GRAPHICS: readonly ClassPlanGraphicsRow[] = [
  STEEL_COLUMN_PLAN_GRAPHICS,
  STEEL_BEAM_PLAN_GRAPHICS,
  PRECAST_BEAM_PLAN_GRAPHICS,
  PAD_FOOTING_PLAN_GRAPHICS,
  FOOTING_PLAN_GRAPHICS,
  FLOOR_DECK_PLAN_GRAPHICS,
  ROOF_DECK_PLAN_GRAPHICS,
  METAL_DECK_PLAN_GRAPHICS,
  SLAB_PLAN_GRAPHICS,
  PILE_CAP_PLAN_GRAPHICS,
  PILE_PLAN_GRAPHICS,
  {
    classId: "struct.rebar",
    label: "Straight reinforcing bar",
    planGraphics(el) {
      if (el.kind !== "component") return null;
      return [{ form: "polyline", closed: true, points: componentPlanOutline(el), pen: "thin" }];
    },
  },
  PEDESTAL_PLAN_GRAPHICS,
];
