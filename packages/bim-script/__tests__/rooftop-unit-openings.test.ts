/**
 * @jest-environment node
 *
 * Openings, types and clashes of one roof together: a typed gable roof keeps its openings through a new type and a
 * move; five rooftop units on a 1 in 12 gable, each with a supply and a return drop, clear their openings and are all
 * reported without them; and any part that comes up through a roof is reported, unless it stands on the roof or fits an
 * opening.
 *
 * Fails on the code before it: a gable roof refused openings, a roof couldn't be retyped, and only ducts and pipes were
 * tested against a roof.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, executeCommand, measuredPlanRings, planGraphicsContext, planGraphicsOf, pointInOutline, surfacesAt, withUpgradePolicy,
  type BimElement, type Command, type ElementId, type ModelState, type Revision, type Vec2,
} from "@permitzip/bim-kernel";
import { resolveSpaceVerticalBounds } from "../../bim-kernel/src/spaces/analytical-boundaries";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { asRoof } from "@permitzip/bim-pack-architecture";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, parts, runScript, sliceModel, units } from "../src";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [point(x0, y0), point(x1, y0), point(x1, y1), point(x0, y1)];
const EMPTY: ModelState = { modelId: "roofs", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
/** The roof's level, mm above project zero. */
const DECK = 4000;
const THICK = 200;

function apply(model: ModelState, ...commands: readonly unknown[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, command) => {
    const result = executeCommand(m, command as Command);
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: (m.revision + 1) as Revision };
  }, model));
}

async function script(model: ModelState, run: (ctx: Parameters<typeof building.roofOpening>[0]) => void): Promise<ModelState> {
  const made = defineScript({ kind: "layout", reads: { levels: true, kinds: ["architecture.roof", "element_type"] }, parameters: {}, run });
  const out = await runScript(made, { slice: sliceModel(model, made.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:rooftop" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return apply(model, ...out.batches);
}

const roofOf = (model: ModelState): BimElement => {
  const el = model.elements.roof;
  if (!el) throw new Error("No roof");
  return el;
};
const place = (outline: readonly Vec2[]) => ({ type: "set_element_placement", elementId: "roof", placement: { kind: "area", levelId: "L2", outline, offsetMm: 0, vertical: "bottom" } });

/** What the clash check says of the roof: the other element, and how bad. */
function roofClashes(model: ModelState): Record<string, string> {
  const engine = new LintEngine();
  engine.build(model);
  const found = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, onlyRules: ["clash-hard", "clash-soft"] }).filter((f) => f.elementIds.includes("roof"));
  const ids = found.map((f) => f.elementIds.find((id) => id !== "roof") ?? "");
  // One finding each, never the same pair twice.
  expect(new Set(ids).size).toBe(ids.length);
  return Object.fromEntries(found.map((f, i) => [ids[i], f.rule]));
}

beforeAll(() => installFirstPartyAddOns());

describe("a typed gable roof with openings", () => {
  const COURT = rect(4000, 3000, 6000, 5000);
  const VENT = [point(1000, 1000), point(2000, 1000), point(1500, 2000)];
  let roof: ModelState;
  beforeAll(async () => {
    roof = await script(EMPTY, (ctx) => {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const level = building.level(ctx, { id: "L2", name: "Level 2", elevation: units.mm(DECK) });
      const r1 = building.roofType(ctx, { id: "R1", name: "R1", thickness: units.mm(180), values: { "architecture.assembly_name": "R1 deck" } });
      building.roofType(ctx, { id: "R2", name: "R2", thickness: units.mm(240) });
      building.roof(ctx, { id: "roof", level, form: "gable", slopeRise: 0.25, slopeDirectionDeg: 90, typeId: r1, points: rect(0, 0, 10_000, 8000), holes: [COURT, VENT] });
      building.roofOpening(ctx, { roof: "roof", center: point(8000, 6000), width: units.mm(500), depth: units.mm(400) });
    });
  });

  it("takes its type's thickness, and its openings come off its area", () => {
    expect(asRoof(roofOf(roof))).toMatchObject({ typeId: "R1", thicknessMm: 180, form: "gable", slope: { rise: 0.25 } });
    // 80 m² less the 2 x 2 m court, the triangle and the 0.5 x 0.4 m opening.
    expect(measuredPlanRings(roofOf(roof))?.netAreaMm2).toBeCloseTo(80e6 - 4e6 - 0.5e6 - 0.2e6, 0);
  });

  it("keeps its openings, slope and place when its type changes or is cleared", async () => {
    const before = asRoof(roofOf(roof));
    if (!before) throw new Error("Not a roof");
    const { thicknessMm: _was, typeId: _r1, ...rest } = before;
    expect(rest.holes).toHaveLength(3);
    const r2 = await script(roof, (ctx) => { building.setType(ctx, "roof", "R2"); });
    expect(asRoof(roofOf(r2))).toEqual({ ...rest, typeId: "R2", thicknessMm: 240 });
    const cleared = await script(r2, (ctx) => { building.setType(ctx, "roof", null); });
    expect(asRoof(roofOf(cleared))).toEqual({ ...rest, thicknessMm: 240 });
  });

  it("moves its openings with it, and keeps its type", () => {
    const before = asRoof(roofOf(roof));
    const moved = asRoof(roofOf(apply(roof, place((before?.outline ?? []).map((p) => ({ x: p.x + 1500, y: p.y - 700 }))))));
    expect(moved).toMatchObject({ typeId: "R1", thicknessMm: 180 });
    expect(moved?.holes).toEqual(before?.holes?.map((hole) => hole.map((p) => ({ x: p.x + 1500, y: p.y - 700 }))));
  });

  it("has no surface over an opening, whatever its shape, and one beside it", () => {
    const over = (x: number, y: number) => {
      const found = surfacesAt(roof, { point: { x, y }, levelId: "L1" as ElementId });
      return found.ok && found.roof?.source.kind === "element" ? found.roof.elevationMm : null;
    };
    expect([over(5000, 4000), over(1500, 1200), over(8000, 6000)]).toEqual([null, null, null]);
    // Beside the triangle, still inside its box; and up the slope from the court.
    expect(over(1050, 1900)).toBeCloseTo(DECK + 1900 * 0.25, 6);
    expect(over(3000, 3000)).toBeCloseTo(DECK + 3000 * 0.25, 6);
  });

  it("still roofs a room whose middle is under an opening, not all of whose roof is open", () => {
    const room = apply(roof, { type: "create_space", spaces: [{ spaceId: "room", levelId: "L1", name: "Office", number: "1", outline: [{ x: 2500, y: 2500 }, { x: 7500, y: 2500 }, { x: 7500, y: 5500 }, { x: 2500, y: 5500 }] }] });
    const space = room.elements.room;
    if (space?.kind !== "space") throw new Error("No room");
    expect(resolveSpaceVerticalBounds(room, space)).toMatchObject({ hasRoofAbove: true, roofElementId: "roof", source: "roof_surface" });
  });

  it("writes its pitch on the roof, not over the opening in its middle", () => {
    const graphics = planGraphicsOf(roofOf(roof), planGraphicsContext(roof, { scale: 100, levelId: "L2", detail: "medium", drawing: "view" })) ?? [];
    const at = graphics.flatMap((g) => (g.form === "text" ? [g.at] : []));
    expect(at).toHaveLength(1);
    const holes = asRoof(roofOf(roof))?.holes ?? [];
    expect(holes.some((hole) => pointInOutline(at[0]!, hole))).toBe(false);
    expect(pointInOutline(at[0]!, asRoof(roofOf(roof))?.outline ?? [])).toBe(true);
  });

  it("refuses an opening that touches the roof's edge, and says what to do", async () => {
    await expect(script(roof, (ctx) => { building.roofOpening(ctx, { roof: "roof", center: point(500, 7000), width: units.mm(1000), depth: units.mm(400) }); })).rejects.toThrow(/strictly inside the outline.*edge cut/);
  });
});

const RISE = 1 / 12;
const RIDGE = 10_000;
/** The underside of the 1 in 12 gable above its level, mm. */
const underside = (y: number) => Math.min(y, 2 * RIDGE - y) * RISE;
const bigRoof = (): Promise<ModelState> => script(EMPTY, (ctx) => {
  building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
  const level = building.level(ctx, { id: "L2", name: "Level 2", elevation: units.mm(DECK) });
  building.roof(ctx, { id: "roof", level, form: "gable", slopeRise: RISE, slopeDirectionDeg: 90, thickness: units.mm(THICK), points: rect(0, 0, 40_000, 2 * RIDGE) });
});

type Box = { readonly l: number; readonly w: number; readonly h: number };
/** A part of one box, or an open box with 2 mm walls, with its base `baseMm` above the roof's level. */
function boxPart(id: string, { l, w, h }: Box, at: Vec2, baseMm: number, shape: "solid" | "open" | "sheets" = "solid", rotationDeg = 0): unknown[] {
  const def = parts.part("Box", { type: id, category: "generic" });
  if (shape === "sheets") {
    // Four thin walls: hollow, though nothing was cut out of it.
    for (const s of [-1, 1]) {
      def.box({ length: units.mm(l), width: units.mm(2), height: units.mm(h) }, { y: units.mm((s * (w - 2)) / 2) });
      def.box({ length: units.mm(2), width: units.mm(w), height: units.mm(h) }, { x: units.mm((s * (l - 2)) / 2) });
    }
  } else {
    def.box({ length: units.mm(l), width: units.mm(w), height: units.mm(h) });
    if (shape === "open") def.box({ length: units.mm(l - 4), width: units.mm(w - 4), height: units.mm(h) }, { cut: true });
  }
  return [
    { type: "save_part_types", label: id, types: [{ typeId: `${id}-type`, definition: def.build() }] },
    { type: "place_part", partId: id, typeId: `${id}-type`, levelId: "L2", position: at, offsetMm: baseMm, mark: id.toUpperCase(), ...(rotationDeg ? { rotationDeg } : {}) },
  ];
}

describe("five rooftop units on a 1 in 12 gable roof", () => {
  /** Curbs on both slopes, across the ridge, by an eave and by a gable end, long side along either axis. */
  const UNITS = [
    { id: "u1", x: 5000, y: 4000, l: 2400, w: 1500 },
    { id: "u2", x: 14_000, y: RIDGE, l: 1500, w: 2400 },
    { id: "u3", x: 22_000, y: 15_500, l: 2400, w: 1500 },
    { id: "u4", x: 30_000, y: 1200, l: 2400, w: 1500 },
    { id: "u5", x: 38_500, y: 12_000, l: 1500, w: 2400 },
  ];
  const DROPS = UNITS.flatMap(({ id, x, y, l, w }) => [["sa", -1], ["ra", 1]].map(([air, side]) => ({
    id: `${id}-${air}`, air: String(air), x: x + (l > w ? Number(side) * 600 : 0), y: y + (l > w ? 0 : Number(side) * 600),
  })));
  /** A supply and a return drop under each unit: square, turned either way or round, drawn up or down, straight or off a main below. */
  const drops = DROPS.flatMap(({ id, air, x, y }, i) => {
    const size = [{ shape: "rect", width: 500, height: 800 }, { shape: "rect", width: 800, height: 500 }, { shape: "round", diameter: 600 }][i % 3];
    const low = Math.round(underside(y)) - 900, high = Math.round(underside(y)) + THICK + 350;
    const ends = [{ x, y, elevationMm: low }, { x, y, elevationMm: high }];
    const points = i % 4 === 3 ? [{ x, y: y - 2500, elevationMm: low }, ...ends] : i % 2 ? [...ends].reverse() : ends;
    return [{ type: "route_run", idPrefix: id, levelId: "L2", domain: "duct", size, system: { id: air, kind: air === "sa" ? "supply_air" : "return_air", name: air }, elevationMm: points[0]!.elevationMm, points }];
  });
  // Each curb and its unit stand on the roof.
  const standing = UNITS.flatMap(({ id, x, y, l, w }) => [
    ...boxPart(`${id}-curb`, { l, w, h: 550 }, { x, y }, underside(y), "open"),
    ...boxPart(`${id}-unit`, { l, w, h: 1200 }, { x, y }, underside(y) + 550),
  ]);
  const cut = (model: ModelState): Promise<ModelState> => script(model, (ctx) => {
    for (const { x, y, l, w } of UNITS) building.roofOpening(ctx, { roof: "roof", center: point(x, y), width: units.mm(l), depth: units.mm(w) });
  });

  let uncut: ModelState;
  beforeAll(async () => { uncut = apply(await bigRoof(), ...drops, ...standing); });

  /** The drop each reported duct piece belongs to. */
  const reported = (found: Record<string, string>) => [...new Set(Object.keys(found).map((id) => id.split("-").slice(0, 2).join("-")))].sort();

  it("reports each of the ten drops through the uncut roof, and neither curb nor unit", () => {
    const found = roofClashes(uncut);
    expect(reported(found)).toEqual(DROPS.map((d) => d.id).sort());
    expect(Object.values(found).filter((rule) => rule === "clash-hard")).toHaveLength(10);
  });

  it("reports nothing once each curb has an opening its size", async () => {
    expect(roofClashes(await cut(uncut))).toEqual({});
  });

  it("reports them all again on a roof that moved off them, and follows openings into a new type", async () => {
    const open = await cut(uncut);
    const typed = await script(open, (ctx) => { building.setType(ctx, "roof", building.roofType(ctx, { id: "R2", name: "R2", thickness: units.mm(260) })); });
    expect(asRoof(roofOf(typed))).toMatchObject({ typeId: "R2", thicknessMm: 260, holes: asRoof(roofOf(open))?.holes });
    expect(roofClashes(typed)).toEqual({});
    const moved = apply(open, place((asRoof(roofOf(open))?.outline ?? []).map((p) => ({ x: p.x + 4000, y: p.y }))));
    expect(reported(roofClashes(moved))).toEqual(DROPS.map((d) => d.id).sort());
  });
});

describe("a part and the roof it meets", () => {
  const AT = { x: 6000, y: 5000 };
  const UNDER = underside(AT.y);
  const TOP = UNDER + THICK;
  const box = { l: 600, w: 600, h: 1000 };
  let whole: ModelState;
  let open: ModelState;
  beforeAll(async () => {
    whole = await bigRoof();
    // The opening is the parts' own size: nothing to spare.
    open = await script(whole, (ctx) => { building.roofOpening(ctx, { roof: "roof", center: point(AT.x, AT.y), width: units.mm(600), depth: units.mm(600) }); });
  });

  it.each(["solid", "open", "sheets"] as const)("reports a %s part up through solid roof, and not through its opening, however snug", (shape) => {
    const part = boxPart("p", box, AT, UNDER - 400, shape);
    expect(roofClashes(apply(whole, ...part))).toEqual({ p: "clash-hard" });
    expect(roofClashes(apply(open, ...part))).toEqual({});
  });

  it("reports a connector from a duct that stops at the roof's underside", () => {
    const duct = { type: "route_run", idPrefix: "sa", levelId: "L2", domain: "duct", size: { shape: "rect", width: 500, height: 500 }, system: { id: "sa", kind: "supply_air", name: "Supply" }, elevationMm: UNDER - 900, points: [AT, { ...AT, elevationMm: UNDER - 60 }] };
    const connector = boxPart("p", { l: 500, w: 500, h: 700 }, AT, UNDER - 60);
    expect(roofClashes(apply(whole, duct, ...connector))).toMatchObject({ p: "clash-hard" });
    expect(roofClashes(apply(open, duct, ...connector))).toEqual({});
  });

  it("reports a slender support and a turned sleeve through it", () => {
    expect(roofClashes(apply(whole, ...boxPart("p", { l: 60, w: 60, h: 1500 }, AT, UNDER - 700)))).toEqual({ p: "clash-hard" });
    // Turned 45 degrees, the same sleeve no longer fits the opening made for it.
    const turned = boxPart("p", box, AT, UNDER - 400, "open", 45);
    expect(roofClashes(apply(open, ...turned))).toEqual({ p: "clash-hard" });
  });

  it("reports a solid part beside its opening, and one that clips its rim", () => {
    for (const x of [AT.x + 300, AT.x + 900]) expect(roofClashes(apply(open, ...boxPart("p", box, { ...AT, x }, UNDER - 400)))).toEqual({ p: "clash-hard" });
  });

  it("leaves alone what stands on the roof: on its deck, at its level's datum, or over an opening", () => {
    // A pipe support on the roof, a unit on its curb and a fan over its opening.
    const support = boxPart("support", { l: 200, w: 200, h: 300 }, { x: 12_000, y: 5000 }, TOP);
    const curb = boxPart("curb", { l: 1200, w: 1200, h: 500 }, { x: 20_000, y: 5000 }, UNDER, "open");
    const unit = boxPart("unit", { l: 1200, w: 1200, h: 900 }, { x: 20_000, y: 5000 }, UNDER + 500);
    const fan = boxPart("fan", { l: 900, w: 900, h: 700 }, AT, TOP);
    expect(roofClashes(apply(open, ...support, ...curb, ...unit, ...fan))).toEqual({});
  });

  it("leaves alone what is fixed under the roof or stands past its edge", () => {
    // A hanger let into the roof from below, and a pole just off the eave that rises past it.
    const hanger = boxPart("hanger", { l: 50, w: 50, h: 1000 }, AT, UNDER - 900);
    const pole = boxPart("pole", { l: 100, w: 100, h: 6000 }, { x: 6000, y: -70 }, -4000);
    expect(roofClashes(apply(whole, ...hanger, ...pole))).toEqual({});
  });
});

describe("a roof that falls to its drain in slope zones, with openings", () => {
  // Two planes falling to a valley at x = 5 m. One opening lies across the valley, one within the east plane.
  const west = { points: rect(0, 0, 5000, 8000), slopeRise: 0.02, slopeDirectionDeg: 180 };
  const east = { points: rect(5000, 0, 10_000, 8000), slopeRise: 0.02, slopeDirectionDeg: 0 };
  const duct = (id: string, x: number, y: number) => ({
    type: "route_run", idPrefix: id, levelId: "L2", domain: "duct", size: { shape: "rect", width: 400, height: 400 }, system: { id: "sa", kind: "supply_air", name: "Supply" },
    elevationMm: -500, points: [{ x, y, elevationMm: -500 }, { x, y, elevationMm: 900 }],
  });
  let whole: ModelState;
  let open: ModelState;
  beforeAll(async () => {
    const roof = await script(EMPTY, (ctx) => {
      const level = building.level(ctx, { id: "L2", name: "Level 2", elevation: units.mm(DECK) });
      const typeId = building.roofType(ctx, { id: "R1", name: "R1", thickness: units.mm(200) });
      building.roof(ctx, { id: "roof", level, typeId, zones: [west, east], points: rect(0, 0, 10_000, 8000) });
    });
    whole = apply(roof, duct("valley", 5000, 4000), duct("east", 8000, 6000));
    open = await script(whole, (ctx) => {
      for (const at of [point(5000, 4000), point(8000, 6000)]) building.roofOpening(ctx, { roof: "roof", center: at, width: units.mm(500), depth: units.mm(500) });
    });
  });

  it("clears what its openings are for, across a valley too, and measures less them", () => {
    expect(roofClashes(whole)).toEqual({ "valley-s1": "clash-hard", "east-s1": "clash-hard" });
    expect(roofClashes(open)).toEqual({});
    expect(measuredPlanRings(roofOf(open))?.netAreaMm2).toBeCloseTo(80e6 - 0.5e6, 0);
  });

  it("keeps its zones and openings through a new type and a move, and refuses a reshape", async () => {
    const before = asRoof(roofOf(open));
    expect(before).toMatchObject({ zones: { length: 2 }, holes: { length: 2 } });
    const typed = await script(open, (ctx) => { building.setType(ctx, "roof", building.roofType(ctx, { id: "R2", name: "R2", thickness: units.mm(300) })); });
    expect(asRoof(roofOf(typed))).toEqual({ ...before, typeId: "R2", thicknessMm: 300 });
    const by = (ring: readonly Vec2[]) => ring.map((p) => ({ x: p.x + 1000, y: p.y }));
    expect(asRoof(roofOf(apply(open, place(by(before?.outline ?? [])))))).toEqual({ ...before, outline: by(before?.outline ?? []), holes: before?.holes?.map(by), zones: before?.zones?.map((z) => ({ ...z, outline: by(z.outline) })) });
    const wider = place((before?.outline ?? []).map((p) => ({ ...p, x: p.x * 1.1 })));
    expect(() => apply(open, { ...wider, placement: { ...wider.placement, holes: before?.holes } })).toThrow(/slope zones/);
  });

  it("stops the valley line at the opening on it, and writes no pitch over an opening", () => {
    const graphics = planGraphicsOf(roofOf(open), planGraphicsContext(open, { scale: 100, levelId: "L2", detail: "medium", drawing: "view" })) ?? [];
    const valley = graphics.flatMap((g) => (g.form === "line" && g.a.x === 5000 && g.b.x === 5000 ? [[g.a.y, g.b.y].sort((a, b) => a - b).join("-")] : []));
    expect([...new Set(valley)].sort()).toEqual(["0-3750", "4250-8000"]);
    const holes = asRoof(roofOf(open))?.holes ?? [];
    const texts = graphics.flatMap((g) => (g.form === "text" ? [g] : []));
    expect(texts.map((t) => t.text)).toEqual(["2%", "2%"]);
    expect(texts.some((t) => holes.some((hole) => pointInOutline(t.at, hole)))).toBe(false);
  });
});
