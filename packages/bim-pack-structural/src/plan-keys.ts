import { draftingItemShown, elevationText, elementsOfKind, paperTextWidth, readableSlab, type Beam, type BimElement, type Column, type Component, type PlanGraphic, type PlanGraphicsContext, type Slab, type Vec2, type Wall } from "@permitzip/bim-kernel";
import { elementTypeValue } from "@permitzip/bim-pack/runtime";
import { beamTosMm, relativeOffsetText, structuralAnnotationOf, tosOffsetFor } from "./annotation-model";
import { footingPlanFootprint, footingPlanOutline, footingTopMm, pedestalOutline } from "./bodies";
import { columnKeyLines } from "./foundation-annotation";
import { foundationDisplayMark } from "./foundation-types";
import { frameSupportsOf, pedestalHeightMm, sectionNameOf } from "./frame";
import { isBareDeck, isSlabOnDeck, slabNoteLines, slabAnnotationStyle, slabCustomNote, slabNoteText, slabToscText, slabTypeMark } from "./slab-types";
import { KEY_SIDE_KEY, KEY_SIDES, type KeySide } from "./key-side";
import { beamCamberInches, camberInchesText, kipsText } from "./tag-fields";
import { DECK_COMPOSITE_SYMBOL } from "./plan-symbols";

/**
 * The keys a structural plan prints, each read from the model every time and never copied:
 *
 * - Column: a leader off the column with its section over its base plate mark, and a typed comment after the mark
 *   (`BP9 - 65 KSI`). Stated once, on the plan of the level the column starts at.
 * - Foundation: a leader off the footing's own edge, its type mark over the elevation of its top.
 * - Steel beam: section, `(studs)` and camber over the line, the offset from the floor and a typed grade under it, and
 *   each end's reaction in kips. A part with no value drops out.
 * - Slab: a box with the top of concrete over the slab's note. Deck: its note in a box, pointing at a circle whose
 *   lines run the way the deck spans.
 *
 * A column's or a foundation's leader turns to another side when its usual one would run into another key. Its words
 * stay readable. `struct.key_side` on the element settles the side by hand.
 *
 * This is the only label these elements have on a plan. Sizes here are printed (paper) mm times the view's scale.
 */

const TEXT_MM = 2;
/** Between a line and the words on it. */
const GAP_MM = 0.8;
const LINE_MM = 3;

const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const own = (el: BimElement, key: string): unknown => (el as { readonly values?: Readonly<Record<string, unknown>> }).values?.[key];
const words = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const unitsOf = (ctx: PlanGraphicsContext) => (ctx.unitSystem === "metric" ? ("metric" as const) : ("imperial" as const));
const text = (at: Vec2, value: string, rotationDeg = 0, anchor: "start" | "middle" | "end" = "middle"): PlanGraphic => ({ form: "tag_place", at, rotationDeg, text: value, heightMm: TEXT_MM, anchor });
const width = (lines: readonly string[]): number => Math.max(0, ...lines.map((l) => paperTextWidth(l, TEXT_MM)));

// ── Which way a key leads ────────────────────────────────────────────────────

const SIDE_SIGNS: Readonly<Record<KeySide, Vec2>> = { up_left: { x: -1, y: 1 }, up_right: { x: 1, y: 1 }, down_left: { x: -1, y: -1 }, down_right: { x: 1, y: -1 } };

const chosenSide = (el: BimElement): KeySide | null => KEY_SIDES.find((s) => s === own(el, KEY_SIDE_KEY)) ?? null;

/** Every way this element's key can be drawn, the usual one first, each made only when it is asked for. None when it prints no key. */
function* keyChoices(el: BimElement, ctx: PlanGraphicsContext): Generator<readonly PlanGraphic[]> {
  const chosen = chosenSide(el);
  const pick = (usual: readonly KeySide[]) => (chosen ? [chosen] : usual);
  if (el.kind === "column") {
    for (const side of pick(["up_left", "up_right", "down_left", "down_right"])) {
      const key = columnKeyAt(el, ctx, side);
      if (key?.length) yield key;
    }
  } else if (el.kind === "component") {
    const sides = pick(foundationStands(el) && onFooting(ctx, el) ? ["down_right", "down_left", "up_right", "up_left"] : ["up_right", "up_left", "down_right", "down_left"]);
    yield* foundationChoices(el, ctx, sides);
  }
}

type Quad = readonly Vec2[];

/** A strip `len` by `h` at `deg` whose bottom edge is centred on `at`. */
function strip(at: Vec2, len: number, h: number, deg: number): Quad {
  const u = { x: Math.cos((deg * Math.PI) / 180), y: Math.sin((deg * Math.PI) / 180) };
  const n = { x: -u.y, y: u.x };
  const [a, b] = [add(at, mul(u, -len / 2)), add(at, mul(u, len / 2))];
  return [a, b, add(b, mul(n, h)), add(a, mul(n, h))];
}

/** What a key covers: a strip for each line of words, and each leader. */
function coverOf(key: readonly PlanGraphic[], s: number): readonly Quad[] {
  return key.flatMap((g): Quad[] => {
    if (g.form === "tag_place" && g.text !== undefined) return [strip(g.at, (paperTextWidth(g.text, TEXT_MM) + 1) * s, TEXT_MM * s, g.rotationDeg ?? 0)];
    if (g.form !== "line") return [];
    const d = sub(g.b, g.a);
    return [strip(mul(add(g.a, g.b), 0.5), Math.hypot(d.x, d.y), 0.3 * s, (Math.atan2(d.y, d.x) * 180) / Math.PI)];
  });
}

/** Whether two convex shapes overlap: no edge of either has the other wholly outside it. */
function quadsMeet(a: Quad, b: Quad): boolean {
  for (const [p, q] of [...loop(a), ...loop(b)]) {
    const n = { x: q.y - p.y, y: p.x - q.x };
    const on = (pts: Quad) => pts.map((v) => v.x * n.x + v.y * n.y);
    const [x, y] = [on(a), on(b)];
    if (Math.max(...x) <= Math.min(...y) || Math.max(...y) <= Math.min(...x)) return false;
  }
  return true;
}

const boundsOf = (pts: Quad): Box => ({ minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) });
const boxesMeet = (a: Box, b: Box): boolean => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

interface Cover { readonly quad: Quad; readonly box: Box }
interface KeyLayout { readonly keys: ReadonlyMap<string, readonly PlanGraphic[]>; readonly covers: readonly Cover[]; readonly solids: readonly (Cover & { readonly id: string })[] }

const coversOf = (key: readonly PlanGraphic[], s: number): Cover[] => coverOf(key, s).map((quad) => ({ quad, box: boundsOf(quad) }));

/** The choice that runs into the fewest other keys, then the fewest columns and footings; the first of equals, so a clear plan keeps the usual side. */
function clearest(el: BimElement, choices: Iterable<readonly PlanGraphic[]>, covers: readonly Cover[], solids: KeyLayout["solids"], s: number): readonly PlanGraphic[] | null {
  let best: { readonly key: readonly PlanGraphic[]; readonly cost: number } | null = null;
  // Each hit only adds cost. An equal cost already loses to the earlier choice.
  choice: for (const key of choices) {
    let cost = 0;
    for (const m of coversOf(key, s)) {
      for (const c of covers) {
        if (boxesMeet(m.box, c.box) && quadsMeet(m.quad, c.quad)) cost += 100;
        if (best && cost >= best.cost) continue choice;
      }
      for (const c of solids) {
        if (c.id !== el.id && boxesMeet(m.box, c.box) && quadsMeet(m.quad, c.quad)) cost++;
        if (best && cost >= best.cost) continue choice;
      }
    }
    if (!best || cost < best.cost) best = { key, cost };
    if (cost === 0) break;
  }
  return best?.key ?? null;
}

const layouts = new WeakMap<object, Map<string, KeyLayout>>();

type Placed = Beam | Column | Component | Wall;

const isOnLevel = (levelId: string | undefined, { placement }: Placed) =>
  !levelId || (typeof placement === "object" && placement && "levelId" in placement ? placement.levelId : undefined) === levelId;

/** Every column's and foundation's key on one level at one scale, each placed clear of the ones before it: chosen sides first, then columns, then foundations. */
function keyLayout(ctx: PlanGraphicsContext): KeyLayout {
  const byPlan = layouts.get(ctx.elements) ?? new Map<string, KeyLayout>();
  layouts.set(ctx.elements, byPlan);
  const cacheKey = `${ctx.levelId}|${ctx.scale}|${unitsOf(ctx)}|${ctx.viewId ?? ""}`;
  const hit = byPlan.get(cacheKey);
  if (hit) return hit;
  const here = (el: Placed) => isOnLevel(ctx.levelId, el);
  const columns = elementsOfKind(ctx.elements, "column").filter((c) => !ctx.levelId || (columnStartLevel(ctx.elements, c) ?? ctx.levelId) === ctx.levelId);
  const foundations = elementsOfKind(ctx.elements, "component").filter((f) => (f.category === "footing" || f.category === "pile" || f.category === "pedestal") && here(f));
  const s = ctx.scale;
  const solids = [
    ...columns.map((c) => ({ id: c.id as string, quad: strip({ x: c.position.x, y: c.position.y - c.size.y / 2 }, c.size.x, c.size.y, 0) })),
    ...foundations.flatMap((f) => {
      const pts = f.category === "footing" ? footingPlanOutline(f) : null;
      if (!pts) return [];
      const b = boundsOf(pts);
      return [{ id: f.id as string, quad: [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }] }];
    }),
  ].map((x) => ({ ...x, box: boundsOf(x.quad) }));
  const reading = (a: { readonly position: Vec2 }, b: { readonly position: Vec2 }) => b.position.y - a.position.y || a.position.x - b.position.x;
  const all = [...[...columns].sort(reading), ...[...foundations].sort(reading)];
  const keys = new Map<string, readonly PlanGraphic[]>();
  const taken = new Map<string, readonly Cover[]>();
  const order = [...all.filter((e) => chosenSide(e)), ...all.filter((e) => !chosenSide(e))];
  // Twice: the second time round a key may give way to one that was placed after it.
  for (let pass = 0; pass < 2; pass++) for (const el of order) {
    taken.delete(el.id);
    const key = clearest(el, keyChoices(el, ctx), [...taken.values()].flat(), solids, s);
    if (!key) continue;
    keys.set(el.id, key);
    taken.set(el.id, coversOf(key, s));
  }
  const covers = [...taken.values()].flat();
  const made = { keys, covers, solids };
  byPlan.set(cacheKey, made);
  return made;
}

/** This element's key as this plan's layout places it. One on another level still keeps clear of this level's keys. */
function placedKey(el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null {
  const plan = keyLayout(ctx);
  const placed = ctx.elements[el.id] === el ? plan.keys.get(el.id) : undefined;
  return placed ?? clearest(el, keyChoices(el, ctx), plan.covers, plan.solids, ctx.scale) ?? (el.kind === "column" && (columnKeyAt(el, ctx, "up_left")?.length === 0) ? [] : null);
}

// ── Columns ──────────────────────────────────────────────────────────────────

/** The leader's slope, up and away from the column. */
const COLUMN_LEADER_DEG = 35;
/** A column this close in plan, whose top is this close to the next one's base, is the same line of columns. */
const STACK_PLAN_MM = 150;
const STACK_HEIGHT_MM = 600;

/** Only an unambiguous continuation can rely on the specification below it. */
function sameSectionBelow(ctx: PlanGraphicsContext, el: BimElement, section: string): BimElement | null {
  const supports = frameSupportsOf({ elements: ctx.elements });
  const me = supports.columnById.get(el.id);
  if (!me || !section) return null;
  let found: BimElement | null = null;
  for (const other of supports.columnById.values()) {
    if (other.id === me.id || other.baseZMm >= me.baseZMm - 1) continue;
    if (Math.hypot(other.position.x - me.position.x, other.position.y - me.position.y) > STACK_PLAN_MM || Math.abs(other.topZMm - me.baseZMm) > STACK_HEIGHT_MM) continue;
    const below = ctx.elements[other.id];
    if (!below || found || sectionNameOf(ctx.elements, below)?.toUpperCase() !== section.toUpperCase()) return null;
    found = below;
  }
  return found;
}

/**
 * The level a column starts on, the one plan that names it: the level it is placed on, or the highest one its foot
 * has reached when it is drawn from a lower level with an offset, as the piece above a splice often is.
 */
export function columnStartLevel(els: PlanGraphicsContext["elements"], el: BimElement): string | null {
  if (el.kind !== "column") return null;
  const levelId = el.placement && "levelId" in el.placement ? el.placement.levelId : null;
  const placed = levelId ? els[levelId] : undefined;
  const foot = frameSupportsOf({ elements: els }).columnById.get(el.id)?.baseZMm;
  if (placed?.kind !== "level" || foot === undefined) return levelId;
  let start = placed;
  for (const l of elementsOfKind(els, "level")) if (l.elevationMm > start.elevationMm && l.elevationMm <= foot + 1) start = l;
  return start.id;
}

function columnKeyAt(el: BimElement, ctx: PlanGraphicsContext, side: KeySide): readonly PlanGraphic[] | null {
  if (el.kind !== "column") return null;
  const lines = columnKeyLines(ctx.elements, el);
  const { section } = lines;
  if (!section && !lines.plate) return null;
  const levelId = columnStartLevel(ctx.elements, el);
  if (ctx.levelId && levelId && levelId !== ctx.levelId) return [];
  const below = sameSectionBelow(ctx, el, section);
  let plate = lines.plate;
  if (below) {
    // Use the same instance-or-type grade as the column schedule. An explicit leader always requests a key.
    const grade = words(elementTypeValue(ctx.elements, el, "struct.grade"));
    const previous = words(elementTypeValue(ctx.elements, below, "struct.grade"));
    if (!chosenSide(el) && grade === previous && plate === columnKeyLines(ctx.elements, below).plate) return [];
    if (grade && grade !== previous && grade !== words(own(el, "struct.grade_note"))) plate = [plate, grade].filter(Boolean).join(" - ");
  }
  const { x: right, y: upward } = SIDE_SIGNS[side];
  const rad = (COLUMN_LEADER_DEG * Math.PI) / 180;
  const along = { x: right * Math.cos(rad), y: upward * Math.sin(rad) };
  // The words run along the leader and read left to right whichever way it goes.
  const up = { x: -right * upward * Math.sin(rad), y: Math.cos(rad) };
  const deg = right * upward * COLUMN_LEADER_DEG;
  const words_ = width([section, plate]);
  // The words start clear of the footing the column stands on, whose own outline is on this plan.
  const reach = columnReach(ctx, el, along);
  const clear = Math.min(34 * ctx.scale, reach > 0 ? reach + 2.5 * ctx.scale : 3 * ctx.scale);
  const start = add(el.position, mul(along, Math.max(el.size.x, el.size.y) / 2));
  const end = add(el.position, mul(along, clear + (words_ + 2) * ctx.scale));
  const mid = add(el.position, mul(along, clear + (words_ / 2 + 1) * ctx.scale));
  return [
    { form: "line", a: start, b: end, pen: "thin" },
    ...(section ? [text(add(mid, mul(up, GAP_MM * ctx.scale)), section, deg)] : []),
    ...(plate ? [text(add(mid, mul(up, -(GAP_MM + TEXT_MM) * ctx.scale)), plate, deg)] : []),
  ];
}

export const columnPlanKey = (el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null => (el.kind === "column" ? placedKey(el, ctx) : null);

/** How far along `dir` the foundation under a column reaches from the column's centre, mm; 0 with none under it. */
function columnReach(ctx: PlanGraphicsContext, el: Extract<BimElement, { kind: "column" }>, dir: Vec2): number {
  let reach = 0;
  for (const f of frameSupportsOf({ elements: ctx.elements }).footings) {
    if (Math.hypot(f.position.x - el.position.x, f.position.y - el.position.y) > STACK_PLAN_MM) continue;
    const half = { x: f.size.x / 2, y: f.size.y / 2 };
    reach = Math.max(reach, Math.min(half.x / Math.abs(dir.x), half.y / Math.abs(dir.y)));
  }
  return reach;
}

// ── Foundations ──────────────────────────────────────────────────────────────

const FOOTING_RISE_MM = 6;

/** How far along its edge, from the end the leader heads for, a leader may start: a quarter in, unless that spot is taken. */
const EDGE_SPOTS = [0.25, 0.1, 0.5, 0.65] as const;

/** A point of the outline to hang the leader from, on the longest side that faces the way it goes. */
function edgePoint(sides: readonly (readonly [Vec2, Vec2])[], centre: Vec2, sign: Vec2, spot: number): Vec2 | null {
  let best: { readonly from: Vec2; readonly to: Vec2; readonly score: number } | null = null;
  for (const [a, b] of sides) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1) continue;
    const m = mul(add(a, b), 0.5);
    let n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    if ((m.x - centre.x) * n.x + (m.y - centre.y) * n.y < 0) n = mul(n, -1);
    const facing = sign.y * n.y * 1.01 + sign.x * n.x;
    if (facing <= 0.2) continue;
    const [from, to] = sign.x * (b.x - a.x) + sign.y * (b.y - a.y) * 0.01 >= 0 ? [a, b] : [b, a];
    const score = len * facing;
    if (!best || score > best.score) best = { from, to, score };
  }
  return best ? add(best.to, mul(sub(best.from, best.to), spot)) : null;
}

const loop = (points: readonly Vec2[]): (readonly [Vec2, Vec2])[] => points.flatMap((a, i) => {
  const b = points[(i + 1) % points.length];
  return b ? [[a, b] as const] : [];
});

/** Top of a footing or pile is where it is placed; a pedestal or pier stands up from there by its height. */
function foundationTopMm(ctx: PlanGraphicsContext, el: BimElement, stands: boolean): number | null {
  const at = footingTopMm(ctx.elements, el);
  if (at === null || !stands) return at;
  const height = pedestalHeightMm(ctx.elements, el);
  return height === null ? null : at + height;
}

const foundationStands = (el: BimElement): boolean => el.kind === "component" && el.category === "pedestal";

/** The sides of a foundation's plan outline a leader can leave from. */
function foundationSides(el: Extract<BimElement, { kind: "component" }>, ctx: PlanGraphicsContext): readonly (readonly [Vec2, Vec2])[] {
  if (el.category === "pile") return el.size.x > 0 ? roundSide(el, el.size.x / 2) : [];
  if (foundationStands(el)) {
    const outline = pedestalOutline(ctx.elements, el);
    return !outline ? [] : outline.length > 8 ? roundSide(el, el.size.x / 2) : loop(outline);
  }
  const footprint = footingPlanFootprint(ctx.elements, el);
  return footprint ? [...footprint.outlines.flatMap(loop), ...footprint.edges] : [];
}

/** Each side in turn from each spot along its edge; then the same with a longer leader, for a crowded plan. */
function* foundationChoices(el: Component, ctx: PlanGraphicsContext, sides: readonly KeySide[]): Generator<readonly PlanGraphic[]> {
  const mark = foundationDisplayMark(ctx.elements, el);
  if (!mark) return;
  const outline = foundationSides(el, ctx);
  const top = foundationTopMm(ctx, el, foundationStands(el));
  const elevation = top === null ? "" : elevationText(top, unitsOf(ctx));
  const s = ctx.scale;
  const length = (width([mark, elevation]) + 2) * s;
  for (const k of [1, 2, 3]) for (const side of sides) for (const spot of EDGE_SPOTS) {
    const sign = SIDE_SIGNS[side];
    const from = edgePoint(outline, el.position, sign, spot);
    if (!from) continue;
    const knee = add(from, mul(sign, k * FOOTING_RISE_MM * s));
    const shoulder = sign.x * length;
    const mid = { x: knee.x + shoulder / 2, y: knee.y };
    yield [
      { form: "line", a: from, b: knee, pen: "thin" },
      { form: "line", a: knee, b: { x: knee.x + shoulder, y: knee.y }, pen: "thin" },
      text({ x: mid.x, y: mid.y + GAP_MM * s }, mark),
      ...(elevation ? [text({ x: mid.x, y: mid.y - (GAP_MM + TEXT_MM) * s }, elevation)] : []),
    ];
  }
}

/** A footing, pile, pedestal or pier: a leader off its own edge, its mark over the elevation of its top. A pedestal on a footing usually leads down, clear of the footing's own. */
export const foundationPlanKey = (el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null => (el.kind === "component" ? placedKey(el, ctx) : null);

function onFooting(ctx: PlanGraphicsContext, el: BimElement): boolean {
  if (el.kind !== "component") return false;
  return frameSupportsOf({ elements: ctx.elements }).footings.some((f) => f.id !== el.id && !f.pedestal && Math.hypot(f.position.x - el.position.x, f.position.y - el.position.y) < STACK_PLAN_MM);
}

/** The short chords of a round shaft its leader can leave from, one each way at 45 degrees. */
function roundSide(el: Extract<BimElement, { kind: "component" }>, r: number): readonly (readonly [Vec2, Vec2])[] {
  const at = (deg: number): Vec2 => ({ x: el.position.x + r * Math.cos((deg * Math.PI) / 180), y: el.position.y + r * Math.sin((deg * Math.PI) / 180) });
  return [45, 135, 225, 315].map((deg) => [at(deg - 3), at(deg + 3)] as const);
}

// ── Steel beams ──────────────────────────────────────────────────────────────

const REACTION_INSET_MM = 1.2;
const REACTIONS = [["struct.reaction_start", 1], ["struct.reaction_end", -1]] as const;

function uprightDeg(rad: number): number {
  let deg = (rad * 180) / Math.PI;
  while (deg > 90) deg -= 180;
  while (deg <= -90) deg += 180;
  return deg;
}

/** The beam's top of steel against the plan's reference where it has one, else against its own floor. */
function beamOffsetText(ctx: PlanGraphicsContext, beam: Beam): string | null {
  const refs = structuralAnnotationOf(ctx.viewHints?.structuralAnnotation)?.references ?? [];
  if (refs.length > 0) return relativeOffsetText(tosOffsetFor(ctx.elements, refs, beam), unitsOf(ctx));
  const level = beam.placement?.kind === "line" ? ctx.elements[beam.placement.levelId] : undefined;
  const tos = beamTosMm(ctx.elements, beam);
  return level?.kind === "level" && tos !== null ? relativeOffsetText({ kind: "offset", mm: tos - level.elevationMm }, unitsOf(ctx)) : null;
}

/** The words of a beam's key: over the line, under it, and at its start and end. */
export function beamKeyWords(el: Beam, ctx: PlanGraphicsContext): { readonly above: string; readonly below: string; readonly start: string; readonly end: string } {
  const studs = own(el, "struct.stud_count");
  const camber = beamCamberInches(ctx.elements, el);
  const above = [
    sectionNameOf(ctx.elements, el) ?? "",
    typeof studs === "number" && Number.isInteger(studs) && studs > 0 ? `(${studs})` : "",
    camber === "unverified" ? "VERIFY CAMBER UNITS" : camber !== null ? `C=${camberInchesText(camber)}"` : "",
  ];
  const offset = beamOffsetText(ctx, el);
  const grade = words(own(el, "struct.grade_note"));
  const [start, end] = REACTIONS.map(([key]) => {
    const raw = own(el, key);
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? `${kipsText(raw)}K` : "";
  });
  return { above: above.filter(Boolean).join(" "), below: [offset ? `[${offset}]` : "", grade ? `[${grade}]` : ""].filter(Boolean).join(" "), start: start ?? "", end: end ?? "" };
}

export function beamPlanKey(el: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null {
  if (el.kind !== "beam") return null;
  const d = sub(el.end, el.start);
  const len = Math.hypot(d.x, d.y);
  if (len < 1000) return null;
  const key = beamKeyWords(el, ctx);
  const s = ctx.scale;
  const u = mul(d, 1 / len);
  const deg = uprightDeg(Math.atan2(d.y, d.x));
  const r = (deg * Math.PI) / 180;
  const up = { x: -Math.sin(r), y: Math.cos(r) };
  const over = GAP_MM * 1.25 * s;
  const under = -(GAP_MM * 1.25 + TEXT_MM) * s;
  const mid = mul(add(el.start, el.end), 0.5);
  // On a beam too short for all of it on one side, the reactions print under the line.
  const row = width([key.above]) + width([key.start]) + width([key.end]) + 4 * REACTION_INSET_MM + 4;
  const reactionSide = row * s > len ? under : over;
  const setback = len > 1200 ? Math.min(200, len * 0.08) : 0;
  const out: PlanGraphic[] = [];
  if (key.above) out.push(text(add(mid, mul(up, over)), key.above, deg));
  if (key.below) out.push(text(add(mid, mul(up, under)), key.below, deg));
  for (const [end, sign, value] of [[el.start, 1, key.start], [el.end, -1, key.end]] as const) {
    if (!value) continue;
    const inward = mul(u, sign);
    const atLeft = inward.x * Math.cos(r) + inward.y * Math.sin(r) > 0;
    out.push(text(add(add(end, mul(inward, setback + REACTION_INSET_MM * s)), mul(up, reactionSide)), value, deg, atLeft ? "start" : "end"));
  }
  return out;
}

// ── Slabs and decks ──────────────────────────────────────────────────────────

const NOTE_PAD_MM = 1.6;
const DECK_CIRCLE_MM = 9;
const DECK_WEDGE_MM = 4;

interface Box { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }

const obstacleIndex = new WeakMap<object, Map<string, readonly Box[]>>();

/** What a note should keep off on one level: columns, footings, beams and walls, and the keys of the first two. */
function obstaclesOn(ctx: PlanGraphicsContext): readonly Box[] {
  const byLevel = obstacleIndex.get(ctx.elements) ?? new Map<string, readonly Box[]>();
  obstacleIndex.set(ctx.elements, byLevel);
  const cacheKey = `${ctx.levelId}|${ctx.scale}`;
  const hit = byLevel.get(cacheKey);
  if (hit) return hit;
  const out: Box[] = [];
  const near = (p: Vec2, half: number) => out.push({ minX: p.x - half, minY: p.y - half, maxX: p.x + half, maxY: p.y + half });
  const here = (el: Placed) => isOnLevel(ctx.levelId, el);
  const line = (a: Vec2, b: Vec2) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (4 * ctx.scale)));
    for (let i = 0; i <= n; i++) near(add(a, mul(sub(b, a), i / n)), 2.5 * ctx.scale);
  };
  for (const c of elementsOfKind(ctx.elements, "column")) if (here(c)) near(c.position, 3 * ctx.scale);
  for (const b of elementsOfKind(ctx.elements, "beam")) if (here(b)) line(b.start, b.end);
  for (const w of elementsOfKind(ctx.elements, "wall")) if (here(w)) line(w.start, w.end);
  for (const f of elementsOfKind(ctx.elements, "component")) {
    if (f.category !== "footing" || !here(f)) continue;
    const pts = footingPlanOutline(f);
    if (pts) out.push(boundsOf(pts));
  }
  out.push(...keyLayout(ctx).covers.map((c) => c.box));
  byLevel.set(cacheKey, out);
  return out;
}

function inside(poly: readonly Vec2[], p: Vec2): boolean {
  let hit = false;
  for (const [a, b] of loop(poly)) if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  return hit;
}

/** Where a note `w` by `h` (model mm) sits in a slab: wholly on it and off its holes, on the clearest spot nearest the middle; null when it doesn't fit. */
function clearSpot(slab: Slab, ctx: PlanGraphicsContext, w: number, h: number, notes: readonly Box[]): Vec2 | null {
  const xs = slab.outline.map((p) => p.x);
  const ys = slab.outline.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs) + w / 2, Math.max(...xs) - w / 2, Math.min(...ys) + h / 2, Math.max(...ys) - h / 2];
  if (x0 > x1 || y0 > y1) return null;
  const holes = slab.placement?.kind === "area" ? (slab.placement.holes ?? []) : [];
  const blocks = [...obstaclesOn(ctx), ...notes, ...notes, ...notes].filter((b) => b.maxX > x0 - w && b.minX < x1 + w && b.maxY > y0 - h && b.minY < y1 + h);
  const middle = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  const reach = Math.hypot(x1 - x0, y1 - y0) || 1;
  const N = 12;
  let best: { readonly at: Vec2; readonly score: number } | null = null;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const at = { x: x0 + ((x1 - x0) * i) / N, y: y0 + ((y1 - y0) * j) / N };
    const corners = [-1, 1].flatMap((sx) => [-1, 0, 1].map((sy) => ({ x: at.x + (sx * w) / 2.001, y: at.y + (sy * h) / 2.001 })));
    if (!corners.every((c) => inside(slab.outline, c)) || holes.some((hole) => corners.some((c) => inside(hole, c)) || inside(hole, at))) continue;
    let covered = 0;
    for (const b of blocks) {
      const ox = Math.min(b.maxX, at.x + w / 2) - Math.max(b.minX, at.x - w / 2);
      const oy = Math.min(b.maxY, at.y + h / 2) - Math.max(b.minY, at.y - h / 2);
      if (ox > 0 && oy > 0) covered += (ox * oy) / (w * h);
    }
    const score = covered + (0.15 * Math.hypot(at.x - middle.x, at.y - middle.y)) / reach;
    if (!best || score < best.score) best = { at, score };
  }
  // On a slab hardly bigger than its note, a note over its beams or footings goes beside it instead.
  const small = w * h > 0.15 * (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
  return best && !(small && best.score > 0.3) ? best.at : null;
}

const rect = (c: Vec2, w: number, h: number): Vec2[] => [{ x: c.x - w / 2, y: c.y - h / 2 }, { x: c.x + w / 2, y: c.y - h / 2 }, { x: c.x + w / 2, y: c.y + h / 2 }, { x: c.x - w / 2, y: c.y + h / 2 }];
const wedge = (a: Vec2, b: Vec2, tip: Vec2): PlanGraphic => ({ form: "polyline", points: [a, b, tip], closed: true, pen: "thin", fill: "#000000" });

/** A circle whose double lines run the way the deck spans. */
function deckMarker(c: Vec2, spanDeg: number, s: number): PlanGraphic[] {
  const r = (DECK_CIRCLE_MM / 2) * s;
  const rad = (spanDeg * Math.PI) / 180;
  const u = { x: Math.cos(rad), y: Math.sin(rad) };
  const n = { x: -u.y, y: u.x };
  const out: PlanGraphic[] = [
    { form: "polyline", points: Array.from({ length: 48 }, (_, i) => ({ x: c.x + r * Math.cos((i * Math.PI) / 24), y: c.y + r * Math.sin((i * Math.PI) / 24) })), closed: true, pen: "none", fill: "#ffffff" },
    { form: "arc", center: c, radiusMm: r, startDeg: 0, sweepDeg: 360, pen: "medium" },
  ];
  for (const pair of [-0.72, -0.36, 0, 0.36, 0.72]) for (const side of [-0.04, 0.04]) {
    const off = (pair + side) * r;
    const half = Math.sqrt(r * r - off * off);
    out.push({ form: "line", a: add(c, add(mul(n, off), mul(u, -half))), b: add(c, add(mul(n, off), mul(u, half))), pen: "thin" });
  }
  return out;
}

/** What a slab's or a deck's note says and how much room it takes. Null when it says nothing. */
function slabNoteOf(el: Slab, ctx: PlanGraphicsContext) {
  if (el.outline.length < 3) return null;
  const units = unitsOf(ctx);
  const style = slabAnnotationStyle(ctx.elements, el);
  const byMark = style === "mark" ? slabTypeMark(ctx.elements, el) : null;
  const says = style === "mark" ? "" : slabNoteText(ctx.elements, el, units, style);
  // A timber floor or a layered assembly is no concrete slab, and this key has nothing to say of it.
  if (!byMark && !says && !slabCustomNote(ctx.elements, el)) return null;
  const head = byMark ? null : slabToscText(ctx.elements, el, units);
  const note = byMark ?? [says, slabCustomNote(ctx.elements, el)].filter(Boolean).join(" ");
  const lines = slabNoteLines(ctx.elements, el, note, style);
  const s = ctx.scale;
  const w = (Math.max(width([...lines, head ?? ""]), 8) + 2 * NOTE_PAD_MM) * s;
  const headH = head ? (LINE_MM + NOTE_PAD_MM * 1.2) * s : 0;
  const boxH = headH + (lines.length * LINE_MM - (LINE_MM - TEXT_MM) + 2 * NOTE_PAD_MM) * s;
  // The ribs of a steel deck. A concrete slab has none to show unless it is stated to be on one.
  const span = (isBareDeck(ctx.elements, el) || isSlabOnDeck(el)) && el.placement?.kind === "area" ? el.placement.spanDirectionDeg : undefined;
  return { head, lines, w, headH, boxH, span, markerH: span === undefined ? 0 : (DECK_WEDGE_MM + DECK_CIRCLE_MM) * s };
}
type SlabNote = NonNullable<ReturnType<typeof slabNoteOf>>;
interface NoteSpot { readonly at: Vec2; /** -1 or 1: the side of the slab it stands beside; 0 on the slab. */ readonly beside: number; readonly box: Box }

/** On the slab where it fits, else beside it on whichever side and height is clearest. */
function noteSpot(el: Slab, ctx: PlanGraphicsContext, n: SlabNote, notes: readonly Box[]): NoteSpot {
  const h = n.boxH + n.markerH;
  const around = (at: Vec2): Box => ({ minX: at.x - n.w / 2, minY: at.y - h / 2, maxX: at.x + n.w / 2, maxY: at.y + h / 2 });
  const on = clearSpot(el, ctx, n.w, h, notes);
  if (on) return { at: on, beside: 0, box: around(on) };
  const b = boundsOf(el.outline);
  const blocks = [...obstaclesOn(ctx), ...notes, ...notes, ...notes];
  let best: (NoteSpot & { readonly cost: number }) | null = null;
  for (const [beside, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 3], [-1, 3], [1, -3], [-1, -3]] as const) {
    const at = { x: (beside > 0 ? b.maxX : b.minX) + beside * (10 * ctx.scale + n.w / 2), y: (b.minY + b.maxY) / 2 + dy * 10 * ctx.scale };
    const box = around(at);
    const cost = blocks.filter((o) => boxesMeet(box, o)).length;
    if (!best || cost < best.cost) best = { at, beside, box, cost };
  }
  return best ?? { at: { x: b.maxX, y: b.maxY }, beside: 1, box: around({ x: b.maxX, y: b.maxY }) };
}

const noteLayouts = new WeakMap<object, Map<string, ReadonlyMap<string, NoteSpot>>>();

/** Where every slab note on one level goes, each clear of the ones before it. The smallest slab, with the least room, is placed first. */
function noteLayout(ctx: PlanGraphicsContext): ReadonlyMap<string, NoteSpot> {
  const noted = slabsNotedBySymbol(ctx);
  // A temporary hide can change which notes need space without editing the model or the view.
  const source = noted.size ? noted : ctx.elements;
  const byPlan = noteLayouts.get(source) ?? new Map<string, ReadonlyMap<string, NoteSpot>>();
  noteLayouts.set(source, byPlan);
  const cacheKey = `${ctx.levelId}|${ctx.scale}|${unitsOf(ctx)}|${ctx.viewId ?? ""}`;
  const hit = byPlan.get(cacheKey);
  if (hit) return hit;
  // Use the same complete ring as the drawing. Never close a broken ring
  // across a missing corner or let one damaged neighbour hide every key.
  const candidates: { slab: Slab; area: number }[] = [];
  for (const stored of elementsOfKind(ctx.elements, "slab")) {
    if (noted.has(stored.id) || (ctx.levelId && (stored.placement?.kind !== "area" || stored.placement.levelId !== ctx.levelId))) continue;
    const slab = readableSlab(stored, "drawing");
    if (!slab) continue;
    const b = boundsOf(slab.outline);
    candidates.push({ slab, area: (b.maxX - b.minX) * (b.maxY - b.minY) });
  }
  const spots = new Map<string, NoteSpot>();
  const occupied: Box[] = [];
  for (const { slab } of candidates.sort((a, b) => a.area - b.area)) {
    const n = slabNoteOf(slab, ctx);
    if (!n) continue;
    const spot = noteSpot(slab, ctx, n, occupied);
    spots.set(slab.id, spot);
    occupied.push(spot.box);
  }
  byPlan.set(cacheKey, spots);
  return spots;
}

const compositeSlabs = new WeakMap<object, Map<string, ReadonlySet<string>>>();

/**
 * The slabs a composite deck symbol on this view notes already: a second note would say it twice. Only a symbol this view
 * draws counts, so one placed on another plan of the floor, hidden or switched off leaves the slab its note.
 */
function slabsNotedBySymbol(ctx: PlanGraphicsContext): ReadonlySet<string> {
  const source = ctx.placedSymbols ?? ctx.elements;
  const byView = compositeSlabs.get(source) ?? new Map<string, ReadonlySet<string>>();
  compositeSlabs.set(source, byView);
  const view = ctx.viewId ? ctx.elements[ctx.viewId] : undefined;
  if (view?.kind !== "view") return new Set();
  const hit = byView.get(view.id);
  if (hit) return hit;
  const noted = new Set<string>();
  const symbols = ctx.placedSymbols ?? elementsOfKind(ctx.elements, "drawing_item").filter((item) => item.ownerId === view.id && draftingItemShown(view, item));
  for (const item of symbols) {
    const linked = item.component?.options?.["linkedSlab"];
    if (item.component?.symbolId === DECK_COMPOSITE_SYMBOL && typeof linked === "string") noted.add(linked);
  }
  byView.set(view.id, noted);
  return noted;
}

export function slabPlanKey(stored: BimElement, ctx: PlanGraphicsContext): readonly PlanGraphic[] | null {
  // A floor is on every plan; only a structural one says what it is made of.
  if (stored.kind !== "slab" || ctx.discipline !== "structure") return null;
  const el = readableSlab(stored, "drawing");
  if (!el) return null;
  if (slabsNotedBySymbol(ctx).has(el.id)) return [];
  const n = slabNoteOf(el, ctx);
  if (!n) return null;
  const { head, lines, w, headH, boxH, span, markerH } = n;
  const s = ctx.scale;
  const plan = noteLayout(ctx);
  // The kernel may have recovered a fresh slab object from its placement.
  // Its own cached box must never be treated as another note to avoid.
  const original = ctx.elements[el.id];
  const sameOutline = original?.kind === "slab" && readableSlab(original, "drawing")?.outline === el.outline;
  const cached = original === stored || sameOutline ? plan.get(el.id) : undefined;
  const { at, beside } = cached ?? noteSpot(el, ctx, n, [...plan].filter(([id]) => id !== el.id).map(([, v]) => v.box));
  const b = boundsOf(el.outline);
  const middle = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  const c = { x: at.x, y: at.y + markerH / 2 };
  const top = c.y + boxH / 2;
  const out: PlanGraphic[] = [];
  // A slab too small for its note has it beside it, pointing in.
  if (beside !== 0 && span === undefined) {
    const near = c.x - (beside * w) / 2;
    out.push(wedge({ x: near, y: top }, { x: near, y: top - Math.min(boxH, 5 * s) }, { x: (beside > 0 ? b.maxX : b.minX) - beside * 3 * s, y: middle.y }));
  }
  if (span !== undefined) {
    const under = c.y - boxH / 2;
    const centre = beside === 0 ? { x: c.x, y: under - (DECK_WEDGE_MM + DECK_CIRCLE_MM / 2) * s } : middle;
    out.push(...deckMarker(centre, span, s));
    out.push(wedge({ x: c.x - w / 2, y: under }, { x: c.x + w / 2, y: under }, { x: centre.x, y: centre.y + (DECK_CIRCLE_MM / 2) * s }));
  }
  out.push({ form: "polyline", points: rect(c, w, boxH), closed: true, pen: "medium", fill: "#ffffff" });
  if (head) {
    out.push(text({ x: c.x, y: top - (NOTE_PAD_MM * 0.9 + TEXT_MM) * s }, head));
    out.push({ form: "line", a: { x: c.x - w / 2, y: top - headH }, b: { x: c.x + w / 2, y: top - headH }, pen: "medium" });
  }
  lines.forEach((l, i) => out.push(text({ x: c.x, y: top - headH - (NOTE_PAD_MM + TEXT_MM + i * LINE_MM) * s }, l)));
  return out;
}
