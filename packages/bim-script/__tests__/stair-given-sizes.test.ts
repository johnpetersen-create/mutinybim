/**
 * @jest-environment node
 *
 * A stair is drawn at the sizes a person gives: `building.stair` used to stretch treads under 280 mm, cap them at
 * 330 mm and deepen a landing to the stair's width without a word. The code minimums belong in the stair checks,
 * which still report such a stair. Stairs saved before, and stairs drawn with no size named, keep their geometry.
 */
import {
  DEFAULT_SETTINGS,
  playCopy,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { STAIR_KIND_ROW, asStair, stairGeometry, stairLayout, type StairLayout } from "@permitzip/bim-pack-architecture";
import { extractStairs3D } from "@permitzip/bim-pack-electrical";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, equipment, parts, runScript, sliceModel, units, type ScriptContext } from "../src";

const { ft, inch } = { ft: units.ft, inch: units.in };
const IN = 25.4;
const FT = 304.8;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

const EMPTY: ModelState = { modelId: "given-sizes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

const attempt = (model: ModelState, command: Command) => withUpgradePolicy(() => true, () => executeCommand(model, command));

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  return commands.reduce((cur, command) => {
    const res = attempt(cur, command);
    if (!res.ok) throw new Error(res.error.message);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, model);
}

const refusal = (model: ModelState, command: Command): string => {
  const res = attempt(model, command);
  if (res.ok) throw new Error(`Expected ${command.type} to be refused`);
  return res.error.message;
};

const LEVELS = (heightMm: number): readonly Command[] => [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: heightMm },
];

/** Run a script on two levels `heightMm` apart and return the model it leaves. */
async function script(heightMm: number, run: (ctx: ScriptContext) => void): Promise<ModelState> {
  const base = apply(EMPTY, LEVELS(heightMm));
  const def = defineScript({ kind: "layout", reads: { all: true, levels: true }, parameters: {}, run(ctx) { run(ctx); ctx.label("Stair at its given sizes"); } });
  const out = await runScript(def, {
    slice: sliceModel(base, def.manifest.reads, [], serverProtocol().features),
    values: {},
    scriptHash: "sha256:given-sizes",
  });
  return out.kind === "edits" ? apply(base, out.batches.flatMap((b) => b.commands)) : base;
}

function layoutOf(model: ModelState, id = "s"): StairLayout {
  const stair = asStair(model.elements[id]!)!;
  const layout = stairLayout(stair, stairGeometry(stair, model.elements)!, 0);
  // The photometric study must stand on the same flights and landings.
  const lit = extractStairs3D(model).find((s) => s.stairId === id)!;
  expect(lit.flights.map((f) => [f.start, f.end, f.widthMm, f.treadMm])).toEqual(layout.flights.map((f) => [f.start, f.end, f.widthMm, f.treadMm]));
  expect(lit.landings.map((l) => l.outline)).toEqual(layout.landings.map((l) => l.outline));
  return layout;
}

/** A landing's depth along the first flight, mm. */
const landingDepth = (l: StairLayout): number => {
  const u = l.flights[0]!.u;
  const along = l.landings[0]!.outline.map((p) => p.x * u.x + p.y * u.y);
  return Math.max(...along) - Math.min(...along);
};

const move = (start: { x: number; y: number }, end: { x: number; y: number }): Command => ({
  type: "set_element_placement", elementId: "s",
  placement: { kind: "line", levelId: "L1", start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" },
});

beforeAll(() => installFirstPartyAddOns());

describe("a stair keeps the sizes it is given", () => {
  const twoFlights = { id: "s", level: "L1", topLevel: "L2", form: "u_shape", width: ft(4), landingDepth: ft(3) } as const;

  it("reports a 24 inch U landing against a 60 inch minimum (#1933)", async () => {
    const model = await script(12 * FT, (ctx) => {
      building.stair(ctx, { ...twoFlights, width: ft(5), landingDepth: ft(2), risers: 22, from: at(0, 0), to: at(10, 0) });
      const review = checks.buildingCode(ctx, { ids: ["s"] }).items.find(i => i.rule === "architecture.stair_landing");
      expect(review).toMatchObject({ status: "fail", measured: 24, required: 60 });
    });
    expect(landingDepth(layoutOf(model))).toBeCloseTo(24 * IN, 3);
    const ctx = { elements: model.elements, floorMm: 0, whole: true };
    const solid = STAIR_KIND_ROW.solid?.(model.elements.s!, ctx);
    if (solid?.form !== "prisms") throw new Error("Missing stair body");
    expect(solid.blocks.at(-1)?.outline).toEqual(layoutOf(model).landings[0]!.outline);
    const extra = STAIR_KIND_ROW.displaySupplement?.(model.elements.s!, ctx);
    if (extra?.form !== "prisms") throw new Error("Missing stair rails");
    const rail = extra.blocks.find(b => b.tilt1);
    expect(rail?.outline[1]?.x).toBeCloseTo(10 * FT, 3);
    expect(extra.blocks.some(b => Math.abs(b.z0 - (12 * FT / 22 - 20)) < 0.01)).toBe(true);
  });

  it.each([
    ["the first run drawn", {}],
    ["the tread named", { tread: inch(10) }],
  ])("U-shaped, 10 + 10 risers, 7'-6\" first run, 3'-0\" landing: %s", async (_, size) => {
    const l = layoutOf(await script(10 * FT, (ctx) => building.stair(ctx, { ...twoFlights, ...size, flightRisers: [10, 10], from: at(0, 0), to: at(7.5, 0) })));
    expect(l.flights.map((f) => f.runMm)).toEqual([expect.closeTo(7.5 * FT, 3), expect.closeTo(7.5 * FT, 3)]);
    expect(l.flights.map((f) => f.treadMm)).toEqual([expect.closeTo(10 * IN, 3), expect.closeTo(10 * IN, 3)]);
    expect(landingDepth(l)).toBeCloseTo(3 * FT, 3);
  });

  it("straight, 20 risers in a 9'-6\" run", async () => {
    const m = await script(10 * FT, (ctx) => building.stair(ctx, { id: "s", level: "L1", topLevel: "L2", risers: 20, from: at(0, 0), to: at(9.5, 0) }));
    const [f] = layoutOf(m).flights;
    expect(f!.runMm).toBeCloseTo(9.5 * FT, 3);
    expect(f!.end).toEqual({ x: expect.closeTo(9.5 * FT, 1), y: 0 });
  });

  it("9 + 15 risers, 10 in. treads, 4'-0\" flights and landing, 8'-4\" between walls", async () => {
    const m = await script(12 * FT, (ctx) => building.stair(ctx, {
      ...twoFlights, landingDepth: ft(4), flightRisers: [9, 15], tread: inch(10), wellGap: inch(4), turn: "left", from: at(0, 0), to: at(1, 0),
    }));
    const l = layoutOf(m);
    expect(l.flights.map((f) => f.risers)).toEqual([9, 15]);
    expect(l.flights.map((f) => f.runMm)).toEqual([expect.closeTo(80 * IN, 3), expect.closeTo(140 * IN, 3)]);
    expect(l.flights.map((f) => f.riserMm)).toEqual([expect.closeTo(6 * IN, 6), expect.closeTo(6 * IN, 6)]);
    expect(landingDepth(l)).toBeCloseTo(4 * FT, 3);
    const across = l.landings[0]!.outline.map((p) => p.y);
    expect(Math.max(...across) - Math.min(...across)).toBeCloseTo(100 * IN, 3);
    // `to` gave only the direction: the record ends where flight 1 does.
    expect(asStair(m.elements.s!)!.end).toEqual({ x: expect.closeTo(80 * IN, 1), y: 0 });
  });

  it("treads deeper than 330 mm, and a straight stair with a short landing", async () => {
    const deep = layoutOf(await script(10 * FT, (ctx) => building.stair(ctx, { ...twoFlights, flightRisers: [10, 10], from: at(0, 0), to: at(10.5, 0) })));
    expect(deep.flights[0]!.treadMm).toBeCloseTo(14 * IN, 3);
    const straight = layoutOf(await script(10 * FT, (ctx) => building.stair(ctx, { ...twoFlights, form: "straight", flightRisers: [10, 10], from: at(0, 0), to: at(18, 0) })));
    expect(straight.flights.map((f) => f.treadMm)).toEqual([expect.closeTo(10 * IN, 3), expect.closeTo(10 * IN, 3)]);
    expect(landingDepth(straight)).toBeCloseTo(3 * FT, 3);
    expect(straight.flights[1]!.end.x).toBeCloseTo(18 * FT, 1);
  });

  it("a landing depth named in the edit itself is kept too, without the kit", () => {
    const m = apply(EMPTY, [...LEVELS(10 * FT), {
      type: "create_element", elementId: "s", kind: "architecture.stair", levelId: "L1", size: { widthMm: 4 * FT },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 7.5 * FT, y: 0 } },
      values: { "architecture.stair_form": "u_shape", "architecture.risers": 20, "architecture.landing_depth_mm": 3 * FT },
    }]);
    expect(landingDepth(layoutOf(m))).toBeCloseTo(3 * FT, 3);
    expect(layoutOf(m).flights[0]!.treadMm).toBeCloseTo(10 * IN, 3);
  });

  it("the stair checks still report it, in the kit and in lint", async () => {
    let failed: readonly string[] = [];
    const m = await script(10 * FT, (ctx) => {
      building.stair(ctx, { ...twoFlights, flightRisers: [10, 10], from: at(0, 0), to: at(7.5, 0) });
      failed = checks.buildingCode(ctx, { ids: ["s"], status: ["fail"] }).items.map((i) => `${i.rule} ${i.subject}: ${i.message}`);
    });
    const lint = withModelStatePacks(m, () => {
      const engine = new LintEngine();
      engine.build(m, []);
      return engine.check({ config: DEFAULT_LINT_CONFIG });
    }).filter((f) => f.elementIds.some((id) => String(id) === "s")).map((f) => f.rule);
    expect(failed).toEqual([
      expect.stringMatching(/stair_riser_tread flight 1: .*treads 10 in\. are under 11 in\./),
      expect.stringMatching(/stair_riser_tread flight 2: .*treads 10 in\. are under 11 in\./),
      expect.stringMatching(/stair_landing landing 1: .*36 in\. deep.*under the 48 in\. minimum/),
    ]);
    expect(lint).toEqual(expect.arrayContaining(["architecture.stair_riser_tread", "architecture.stair_landing"]));
  });

  it("keeps its tread when it moves or its risers change; a new run gives a new tread", async () => {
    const m = await script(10 * FT, (ctx) => building.stair(ctx, { ...twoFlights, flightRisers: [10, 10], from: at(0, 0), to: at(7.5, 0) }));
    const turned = apply(m, [move({ x: 1000, y: 0 }, { x: 1000, y: 2286 })]);
    expect(layoutOf(turned).flights[0]!.treadMm).toBeCloseTo(254, 3);
    const more = apply(turned, [{ type: "set_element_values", elementIds: ["s"], values: { "architecture.risers": 22, "architecture.flight1_risers": 11 } }]);
    expect(layoutOf(more).flights[0]).toMatchObject({ treads: 10, treadMm: expect.closeTo(254, 3) });
    expect(STAIR_KIND_ROW.shape?.points?.(more.elements.s!)[1]?.y).toBeCloseTo(2540, 3);
    const shorter = apply(more, [move({ x: 1000, y: 0 }, { x: 1000, y: 2286 })]);
    expect(layoutOf(shorter).flights[0]!.treadMm).toBeCloseTo(228.6, 3);
    const longer = apply(turned, [move({ x: 1000, y: 0 }, { x: 1000, y: 2700 })]);
    expect(layoutOf(longer).flights[0]!.treadMm).toBeCloseTo(300, 3);
    expect(landingDepth(layoutOf(longer))).toBeCloseTo(3 * FT, 3);
  });

  it("keeps an edited tread when the automatic-riser placement is translated or rotated", async () => {
    const m = await script(3000, (ctx) => building.stair(ctx, {
      id: "s", level: "L1", topLevel: "L2", from: at(0, 0), to: at(1, 0), tread: units.mm(250),
    }));
    const edited = apply(m, [{ type: "set_element_values", elementIds: ["s"], values: { "architecture.tread_depth_mm": 300 } }]);
    expect(layoutOf(edited).flights[0]).toMatchObject({ treads: 16, runMm: 4800 });
    // The shape callback has no level context to count the risers and still supplies the original handles.
    const points = STAIR_KIND_ROW.shape?.points?.(edited.elements.s!) ?? [];
    const dx = (points[1]?.x ?? 0) - (points[0]?.x ?? 0);
    expect(dx).toBe(4000);
    for (const end of [{ x: dx, y: 1000 }, { x: 0, y: 1000 + dx }]) {
      const shifted = apply(edited, [move({ x: 0, y: 1000 }, end)]);
      expect(layoutOf(shifted).flights[0]).toMatchObject({ treads: 16, runMm: 4800, treadMm: 300 });
      expect(asStair(shifted.elements.s!)?.end).toEqual({ x: end.x ? 4800 : 0, y: end.x ? 1000 : 5800 });
    }
    const longer = apply(edited, [move({ x: 0, y: 0 }, { x: 5120, y: 0 })]);
    expect(layoutOf(longer).flights[0]?.treadMm).toBe(320);
  });

  it("requires four resolved risers for a second flight even when the default tread was enough", async () => {
    expect(refusal(apply(EMPTY, LEVELS(400)), {
      type: "create_element", elementId: "s", kind: "architecture.stair", levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 600, y: 0 } },
      values: { "architecture.stair_form": "u_shape" },
    })).toMatch(/four risers/);
    const straight = await script(400, (ctx) => building.stair(ctx, {
      id: "s", level: "L1", topLevel: "L2", from: at(0, 0), to: { x: units.mm(600), y: ft(0) },
    }));
    const edit = (values: Record<string, number | string | null>): Command => ({ type: "set_element_values", elementIds: ["s"], values });
    expect(asStair(straight.elements.s!)?.treadMm).toBeUndefined();
    expect(layoutOf(straight).flights[0]).toMatchObject({ risers: 3, treadMm: 300 });
    for (const form of ["u_shape", "l_shape"]) {
      expect(refusal(straight, edit({ "architecture.stair_form": form }))).toMatch(/four risers/);
    }
    expect(refusal(straight, edit({ "architecture.landing_depth_mm": 1200 }))).toMatch(/four risers/);
    const split = apply(straight, [edit({ "architecture.stair_form": "u_shape", "architecture.risers": 4 })]);
    expect(layoutOf(split).flights.map((f) => f.risers)).toEqual([2, 2]);
    for (const risers of [3, null]) {
      expect(refusal(split, edit({ "architecture.risers": risers }))).toMatch(/four risers/);
    }
  });

  it("guests see measured treads and revised flights without receiving a private mark", async () => {
    const m = await script(10 * FT, (ctx) => building.stair(ctx, { ...twoFlights, flightRisers: [10, 10], from: at(0, 0), to: at(7.5, 0) }));
    const edited = apply(m, [{ type: "set_element_values", elementIds: ["s"], values: { "architecture.flight1_risers": 9, "architecture.stair_turn": "right", mark: "Private stair" } }]);
    const guest = playCopy(edited).model;
    expect(layoutOf(guest)).toEqual(layoutOf(edited));
    expect(JSON.stringify(guest.elements.s)).not.toContain("Private stair");
  });

  it("uses automatic risers when adding a landing and bounds display detail for outsize saved lengths", async () => {
    const m = await script(400, (ctx) => building.stair(ctx, { id: "s", level: "L1", topLevel: "L2", tread: inch(11), from: at(0, 0), to: at(2, 0) }));
    expect(refusal(m, { type: "set_element_values", elementIds: ["s"], values: { "architecture.stair_form": "u_shape" } })).toMatch(/four risers/);
    const saved = { ...m.elements.s!, values: { "architecture.tread_depth_mm": 2_000_000 } } as BimElement;
    const extra = STAIR_KIND_ROW.displaySupplement?.(saved, { elements: m.elements, floorMm: 0, whole: true });
    if (extra?.form !== "prisms") throw new Error("Missing stair rails");
    expect(extra.blocks.length).toBeLessThan(2200);
  });

  it("refuses what it can't draw as given, and says what to give", async () => {
    const draw = (spec: Partial<Parameters<typeof building.stair>[1]>) => script(10 * FT, (ctx) => building.stair(ctx, { ...twoFlights, flightRisers: [10, 10], from: at(0, 0), to: at(7.5, 0), ...spec }));
    // A run no stair has is a direction with no size: ask for the tread instead of guessing one.
    await expect(draw({ to: at(1, 0) })).rejects.toThrow(/9 treads 34 mm .*give the tread depth/);
    await expect(draw({ to: at(40, 0) })).rejects.toThrow(/give the tread depth/);
    await expect(draw({ landingDepth: inch(0) })).rejects.toThrow(/landing depth must be positive/);
    await expect(draw({ wellGap: inch(-1) })).rejects.toThrow(/well gap must be zero or greater/);
    await expect(draw({ tread: inch(1) })).rejects.toThrow(/at least 100 mm/);
    // The second flight of an L leaves its landing sideways, so a landing shallower than that flight can't hold it.
    await expect(draw({ form: "l_shape" })).rejects.toThrow(/landing of an L-shaped stair .* as deep as the stair is wide/);
    await expect(draw({ form: "straight", to: at(2, 0) })).rejects.toThrow(/leaves no room/);
  });
});

describe("stairs with no size named, and stairs already saved, keep their geometry", () => {
  const saved = (values: Readonly<Record<string, string | number>>, end: number): BimElement => ({
    id: "s", kind: "architecture.stair", levelId: "L1", start: { x: 0, y: 0 }, end: { x: end, y: 0 }, widthMm: 4 * FT,
    values, partition: { level: "Level 1", zone: "*", discipline: "architecture" }, version: 0, authoredRev: {},
  }) as unknown as BimElement;
  const withSaved = (el: BimElement): ModelState => { const m = apply(EMPTY, LEVELS(10 * FT)); return { ...m, elements: { ...m.elements, s: el } }; };
  const U = { "architecture.stair_form": "u_shape", "architecture.risers": 20, "architecture.landing_depth_mm": 3 * FT };

  it("still reads and accepts an unrelated edit to an older three-riser U stair", () => {
    const legacy = withSaved(saved({ "architecture.stair_form": "u_shape", "architecture.risers": 3 }, 600));
    const changed = apply(legacy, [{ type: "set_element_values", elementIds: ["s"], values: { mark: "Stair 1" } }]);
    expect(asStair(changed.elements.s!)).toMatchObject({ form: "u_shape", risers: 3 });
    expect(layoutOf(changed)).toEqual(layoutOf(legacy));
  });

  it("a saved U stair is still drawn with 280 mm treads and a landing as deep as it is wide, also after a move", () => {
    const m = withSaved(saved(U, 7.5 * FT));
    for (const model of [m, apply(m, [move({ x: 0, y: 500 }, { x: 7.5 * FT, y: 500 })])]) {
      expect(layoutOf(model).flights.map((f) => f.treadMm)).toEqual([280, 280]);
      expect(landingDepth(layoutOf(model))).toBeCloseTo(4 * FT, 3);
    }
  });

  it("a stair drawn with no size named keeps the default treads", () => {
    const draw = (values: Readonly<Record<string, string | number>>) => layoutOf(apply(EMPTY, [...LEVELS(10 * FT), {
      type: "create_element", elementId: "s", kind: "architecture.stair", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 2000, y: 0 } }, values,
    }]));
    expect(draw({ "architecture.risers": 20 }).flights[0]!.treadMm).toBe(280);
    expect(draw({ "architecture.risers": 20, "architecture.stair_form": "u_shape" }).flights[0]!.treadMm).toBe(280);
  });

  it("a scripted run the defaults already draw stores no tread of its own", async () => {
    const m = await script(10 * FT, (ctx) => building.stair(ctx, { id: "s", level: "L1", topLevel: "L2", form: "u_shape", flightRisers: [10, 10], from: at(0, 0), to: { x: units.mm(2700), y: ft(0) } }));
    expect(m.elements.s).toMatchObject({ values: expect.not.objectContaining({ "architecture.tread_depth_mm": expect.anything() }) });
    expect(m.elements.s).toMatchObject({ values: expect.not.objectContaining({ "architecture.tread_from_run": expect.anything() }) });
    expect(layoutOf(m).flights[0]!.treadMm).toBe(300);
  });

  it("naming the tread makes a saved stair drawn as given; a short landing alone is refused, never widened in silence", () => {
    const m = withSaved(saved(U, 7.5 * FT));
    const set = (values: Readonly<Record<string, number | string | null>>): Command => ({ type: "set_element_values", elementIds: ["s"], values });
    expect(refusal(m, set({ "architecture.landing_depth_mm": 1000 }))).toMatch(/architecture\.tread_depth_mm/);
    expect(refusal(m, set({ "architecture.tread_depth_mm": 10 }))).toMatch(/at least 100 mm/);
    expect(refusal(m, set({ "architecture.tread_from_run": 1 }))).toMatch(/only when a stair is made/);
    const given = apply(m, [set({ "architecture.tread_depth_mm": 254 })]);
    expect(layoutOf(given).flights.map((f) => f.treadMm)).toEqual([254, 254]);
    expect(landingDepth(layoutOf(given))).toBeCloseTo(3 * FT, 3);
    expect(refusal(given, set({ "architecture.stair_form": "l_shape" }))).toMatch(/L-shaped stair/);
    expect(refusal(given, set({ "architecture.tread_depth_mm": null }))).toMatch(/architecture\.tread_depth_mm/);
  });
});

it("a custom part still can't be classed as a stair: the class promises flights a part doesn't have", async () => {
  await expect(script(10 * FT, (ctx) => {
    const steps = parts.part("Steps", { type: "3 ft", category: "generic", hosting: "free" });
    steps.box({ length: ft(3), width: ft(3), height: ft(3) });
    ctx.edit({ type: "save_part_types", label: "Steps", types: [{ typeId: "test.steps", definition: steps.build() }] });
    const part = equipment.place(ctx, { level: "L1", type: "test.steps", at: at(0, 0), mark: "STEPS" });
    equipment.setClass(ctx, { parts: part, classId: "arch.stair" });
  })).rejects.toThrow(/Stairs is a class of architecture\.stairs/);
});
