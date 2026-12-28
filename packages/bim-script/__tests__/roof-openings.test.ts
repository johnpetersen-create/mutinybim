/**
 * @jest-environment node
 *
 * A roof hosts openings the way a slab does: `building.roofOpening` cuts any roof form, the cut shows in plan, in the
 * body and in the takeoff, it moves with the roof, and the clash check reads it.
 *
 * Fails on the code before it: a gable or hip roof refused holes, `building.floorOpening` took only slabs, roofs had
 * no takeoff, a curb through a roof was never reported and a duct in a snug roof opening was.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, distanceToOutline, executeCommand, kindRowOf, measureElement, planGraphicsContext, planGraphicsOf, planRings, pointInOutline,
  withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { asRoof } from "@permitzip/bim-pack-architecture";
import { serverProtocol } from "@permitzip/bim-sync";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { elementSolid, viewSolid3d } from "../../bim-kernel/src/drawing/solids";
import { building, defineScript, parts, runScript, sliceModel, units } from "../src";

const FORMS = ["flat", "shed", "gable", "hip"] as const;
type Form = (typeof FORMS)[number];
const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const RISE = 0.25;
const SLOPE = Math.hypot(1, RISE);
/** Off the ridge (y = 4000) and off it: 1.0 x 0.8 m, plumb. */
const OPENING = { center: point(5000, 1500), width: units.mm(1000), depth: units.mm(800) };
/** The underside over the opening's middle, above L2. */
const underside = (form: Form) => (form === "flat" ? 0 : 1500 * RISE);

function apply(model: ModelState, ...commands: readonly unknown[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, command) => {
    const result = executeCommand(m, command as Command);
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: (m.revision + 1) as Revision };
  }, model));
}

async function script(model: ModelState, run: (ctx: Parameters<typeof building.roofOpening>[0]) => void): Promise<ModelState> {
  const made = defineScript({ kind: "layout", reads: { levels: true, kinds: ["slab", "architecture.roof"] }, parameters: {}, run });
  const out = await runScript(made, { slice: sliceModel(model, made.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:roof-openings" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return apply(model, ...out.batches);
}

const drawn = (form: Form): Promise<ModelState> =>
  script({ modelId: "roofs", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
    const level = building.level(ctx, { id: "L2", name: "Level 2", elevation: units.mm(4000) });
    building.roof(ctx, { id: "roof", level, form, thickness: units.mm(200), points: [point(0, 0), point(10_000, 0), point(10_000, 8000), point(0, 8000)], ...(form === "flat" ? {} : { slopeRise: RISE, slopeDirectionDeg: 90 }) });
    building.floor(ctx, { id: "slab", level: "L1", thickness: units.mm(150), points: [point(0, 0), point(2000, 0), point(2000, 2000), point(0, 2000)] });
  });
const cut = (model: ModelState, opening: Omit<Parameters<typeof building.roofOpening>[1], "roof"> = OPENING) => script(model, (ctx) => { building.roofOpening(ctx, { roof: "roof", ...opening }); });

const roofOf = (model: ModelState): BimElement => {
  const el = model.elements.roof;
  if (!el) throw new Error("No roof");
  return el;
};
const quantities = (model: ModelState) => measureElement(model.elements, roofOf(model))?.values ?? {};
const duct = (x: number, sizeMm = 400) => ({
  type: "route_run", idPrefix: "duct", levelId: "L2", domain: "duct", size: { shape: "rect", width: sizeMm, height: sizeMm },
  system: { id: "sa", kind: "supply_air", name: "Supply" }, elevationMm: -1000, points: [{ x, y: 1500 }, { x, y: 1500, elevationMm: 4000 }],
});
/** A 600 mm sheet-metal curb, 1.2 m tall, its bottom `baseMm` above L2. */
function curb(x: number, baseMm: number, hollow = true) {
  const def = parts.part("Curb", { type: hollow ? "Open" : "Solid", category: "generic" });
  def.box({ length: units.mm(600), width: units.mm(600), height: units.mm(1200) });
  if (hollow) def.box({ length: units.mm(560), width: units.mm(560), height: units.mm(1200) }, { cut: true });
  return [
    { type: "save_part_types", label: "Curb", types: [{ typeId: "curb-type", definition: def.build() }] },
    { type: "place_part", partId: "curb", typeId: "curb-type", levelId: "L2", position: { x, y: 1500 }, offsetMm: baseMm, mark: "C-1" },
  ];
}
const clashes = (model: ModelState): string[] => {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, onlyRules: ["clash-hard", "clash-soft"] }).filter((f) => f.elementIds.includes("roof")).map((f) => f.rule);
};

describe.each(FORMS)("an opening in a %s roof", (form) => {
  let solid: ModelState;
  let open: ModelState;
  beforeAll(async () => {
    installFirstPartyAddOns();
    solid = await drawn(form);
    open = await cut(solid);
  });

  it("keeps the roof and adds to the openings it has", async () => {
    const { holes, ...rest } = asRoof(roofOf(open)) ?? {};
    expect(rest).toEqual(asRoof(roofOf(solid)));
    expect(holes).toHaveLength(1);
    const two = await cut(open, { center: point(2500, 6500), diameter: units.mm(300) });
    expect(planRings(roofOf(two))?.holes.map((h) => h.length)).toEqual([4, 64]);
  });

  it("is cut in the body and drawn in plan", () => {
    const over = (model: ModelState, x: number, y: number) => {
      const solidShape = kindRowOf("architecture.roof")?.solid?.(roofOf(model), { elements: model.elements, floorMm: 4000 });
      return solidShape?.form === "prisms" && solidShape.blocks.some((b) => pointInOutline({ x, y }, b.outline));
    };
    expect([over(solid, 5000, 1500), over(open, 5000, 1500), over(open, 4000, 1500)]).toEqual([true, false, true]);
    const rings = (model: ModelState) => (planGraphicsOf(roofOf(model), planGraphicsContext(model, { scale: 100, levelId: "L2", detail: "medium", drawing: "view" })) ?? []).filter((g) => g.form === "polyline").length;
    expect(rings(open) - rings(solid)).toBe(1);
  });

  it("draws in 3D as whole plates, with no line where the body is divided round it", () => {
    const whole = elementSolid(open, roofOf(open), 4000);
    const seen = viewSolid3d(open, roofOf(open), 4000);
    const plates = { flat: 1, shed: 1, gable: 2, hip: 4 }[form];
    expect(whole?.pieces.length).toBeGreaterThan(plates);
    // The cut plate is one mesh: 12 edges round its outside and 12 round its opening.
    expect(seen?.pieces).toHaveLength(plates - 1);
    expect(seen?.mesh?.edges.filter((e) => e.sharp)).toHaveLength(24);
  });

  it("comes off the takeoff's plan area, sloped surface and volume", () => {
    const k = form === "flat" ? 1 : SLOPE;
    expect(quantities(solid)["qto.area"]).toBeCloseTo(80, 6);
    expect(quantities(open)["qto.area"]).toBeCloseTo(79.2, 6);
    expect(quantities(open)["qto.area_surface"]).toBeCloseTo(79.2 * k, 6);
    expect(quantities(open)["qto.volume"]).toBeCloseTo(79.2 * 0.2, 6);
  });

  it("moves with the roof, closes on request and goes when the roof is deleted", () => {
    const outline = asRoof(roofOf(open))!.outline;
    const place = (to: readonly { x: number; y: number }[], holes?: unknown) => ({ type: "set_element_placement", elementId: "roof", placement: { kind: "area", levelId: "L2", outline: to, offsetMm: 0, vertical: "bottom", ...(holes ? { holes } : {}) } });
    const moved = apply(open, place(outline.map((p) => ({ x: p.x + 1500, y: p.y }))));
    expect(planRings(roofOf(moved))?.holes[0]?.[0]).toEqual({ x: 6000, y: 1100 });
    expect(quantities(moved)["qto.area"]).toBeCloseTo(79.2, 6);
    expect(quantities(apply(open, place(outline, [])))["qto.area"]).toBeCloseTo(80, 6);
    expect(apply(open, { type: "delete_elements", ids: ["roof"], policy: "disconnect" }).elements.roof).toBeUndefined();
  });

  it("clears a duct that fits it, however snug, and no other", async () => {
    const snug = await cut(solid, { center: point(5000, 1500), width: units.mm(450), depth: units.mm(450) });
    expect(clashes(apply(solid, duct(5000)))).toContain("clash-hard");
    expect(clashes(apply(open, duct(5000)))).toEqual([]);
    expect(clashes(apply(snug, duct(5000)))).toEqual([]);
    expect(clashes(apply(snug, duct(5100)))).toContain("clash-hard");
    expect(clashes(apply(open, duct(8000)))).toContain("clash-hard");
  });

  it("reports a curb that comes up through it, not one that stands on it", () => {
    const below = underside(form) - 400;
    expect(clashes(apply(solid, ...curb(5000, below)))).toEqual(["clash-hard"]);
    expect(clashes(apply(open, ...curb(5000, below)))).toEqual([]);
    expect(clashes(apply(open, ...curb(5400, below)))).toEqual(["clash-hard"]);
    expect(clashes(apply(solid, ...curb(5000, underside(form))))).toEqual([]);
    expect(clashes(apply(solid, ...curb(5000, underside(form), false)))).toEqual([]);
  });
});

describe("openings and the shape of a roof", () => {
  const planLines = (model: ModelState) => (planGraphicsOf(roofOf(model), planGraphicsContext(model, { scale: 100, levelId: "L2", detail: "medium", drawing: "view" })) ?? []).flatMap((g) => (g.form === "line" ? [g] : []));

  it.each(["gable", "hip"] as const)("writes a %s roof's pitch on a slope, clear of the ridge, the hips and an opening", async (form) => {
    const drawing = (model: ModelState) => planGraphicsOf(roofOf(model), planGraphicsContext(model, { scale: 100, levelId: "L2", detail: "medium", drawing: "view" })) ?? [];
    const pitch = (model: ModelState) => drawing(model).flatMap((g) => (g.form === "text" && g.text === "3 in 12" ? [g.at] : []));
    const uncut = await drawn(form);
    const [first] = pitch(uncut);
    // The second opening is cut where the uncut roof has its pitch.
    const open = await cut(await cut(uncut, { ...OPENING, center: point(5000, 4000) }), { ...OPENING, center: point(first!.x, first!.y) });
    for (const model of [uncut, open]) {
      const at = pitch(model);
      expect(at).toHaveLength(1);
      const lines = drawing(model).flatMap((g) => (g.form === "line" ? [distanceToOutline(at[0]!, [g.a, g.b])] : []));
      // The text is 200 mm tall at 1:100, so half of it reaches 100 mm.
      expect(Math.min(...lines)).toBeGreaterThan(300);
      expect(planRings(roofOf(model))?.holes.some((hole) => pointInOutline(at[0]!, hole))).toBe(false);
    }
  });

  it("cuts both slopes and breaks the ridge line across a ridge", async () => {
    const open = await cut(await drawn("gable"), { center: point(5000, 4000), width: units.mm(1000), depth: units.mm(1000) });
    expect(quantities(open)["qto.area"]).toBeCloseTo(79, 6);
    // The pitch arrow adds a shaft and two wings. Only the two ridge segments lie on the centreline.
    const lines = planLines(open);
    const ridge = lines.filter(({ a, b }) => Math.abs(a.y - 4000) < 1e-6 && Math.abs(b.y - 4000) < 1e-6);
    expect(lines).toHaveLength(ridge.length + 3);
    for (const { a, b } of lines) {
      expect(Math.max(a.x, b.x) <= 4500 || Math.min(a.x, b.x) >= 5500 ||
        Math.max(a.y, b.y) <= 3500 || Math.min(a.y, b.y) >= 4500).toBe(true);
    }
    expect(ridge.map(({ a, b }) => [a.x, b.x].sort((p, q) => p - q)).sort((p, q) => p[0]! - q[0]!).map((x) => x.map(Math.round))).toEqual([[0, 4500], [5500, 10_000]]);
  });

  it("keeps every hole a saved roof or slab has, however many scripts cut it, and refuses one over another", async () => {
    const empty: ModelState = { modelId: "saved", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const corners = [point(0, 0), point(12_000, 0), point(12_000, 9000), point(0, 9000)];
    const saved = await script(empty, (ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Shed", elevation: units.mm(0) });
      building.roof(ctx, { id: "roof", level, form: "gable", slopeRise: 1 / 12, slopeDirectionDeg: 90, baseOffset: units.mm(3658), thickness: units.mm(51), points: corners });
      building.floor(ctx, { id: "slab", level, thickness: units.mm(150), points: corners });
    });
    const hole = (x: number) => ({ center: point(x, 2400), width: units.mm(1200), depth: units.mm(1200) });
    const both = (model: ModelState, ...at: readonly number[]) => script(model, (ctx) => {
      for (const x of at) {
        building.roofOpening(ctx, { roof: "roof", ...hole(x) });
        building.floorOpening(ctx, { floor: "slab", ...hole(x) });
      }
    });
    const lefts = (model: ModelState, id: string) => planRings(model.elements[id]!)?.holes.map((ring) => Math.min(...ring.map((q) => q.x)));
    // Two calls in one script, then a third by a later script.
    const three = await both(await both(saved, 3000, 6000), 9000);
    expect([lefts(three, "roof"), lefts(three, "slab")]).toEqual([[2400, 5400, 8400], [2400, 5400, 8400]]);
    const { holes: _holes, ...roof } = asRoof(three.elements.roof!) ?? {};
    expect(roof).toEqual(asRoof(saved.elements.roof!));
    for (const cutAgain of [
      script(three, (ctx) => { building.roofOpening(ctx, { roof: "roof", ...hole(3500) }); }),
      script(three, (ctx) => { building.floorOpening(ctx, { floor: "slab", ...hole(3500) }); }),
    ]) await expect(cutAgain).rejects.toThrow(/holes 1 and 4 overlap/);
  });

  describe.each([["roof", "roofOpening"], ["slab", "floorOpening"]] as const)("on a %s", (host, fn) => {
    const corners = [point(0, 0), point(12_000, 0), point(12_000, 9000), point(0, 9000)];
    const L = [[2000, 1000], [6000, 1000], [6000, 2000], [3000, 2000], [3000, 3500], [2000, 3500]] as const;
    const saved = () => script({ modelId: "shapes", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Shed", elevation: units.mm(0) });
      building.roof(ctx, { id: "roof", level, form: "gable", slopeRise: 1 / 12, slopeDirectionDeg: 90, thickness: units.mm(200), points: corners });
      building.floor(ctx, { id: "slab", level, thickness: units.mm(150), points: corners });
    });
    const add = (ctx: Parameters<typeof building.roofOpening>[0], shape: Omit<Parameters<typeof building.roofOpening>[1], "roof">) => (fn === "roofOpening" ? building.roofOpening(ctx, { roof: host, ...shape }) : building.floorOpening(ctx, { floor: host, ...shape }));
    const holes = (model: ModelState) => planRings(model.elements[host]!)?.holes ?? [];

    it("cuts an opening of any shape, and closes one by a point in it", async () => {
      const start = await saved();
      const cutTwice = await script(start, (ctx) => {
        add(ctx, { points: L.map(([x, y]) => point(x, y)) });
        add(ctx, { center: point(9000, 4500), diameter: units.mm(600) });
      });
      expect(holes(cutTwice)[0]).toEqual(L.map(([x, y]) => ({ x, y })));
      expect(holes(cutTwice)).toHaveLength(2);
      const one = await script(cutTwice, (ctx) => { building.removeOpening(ctx, { host, at: point(9000, 4500) }); });
      expect(holes(one)).toEqual([holes(cutTwice)[0]]);
      // In the L's notch there is no opening, so nothing is closed.
      await expect(script(one, (ctx) => { building.removeOpening(ctx, { host, at: point(5000, 3000) }); })).rejects.toThrow(`No opening in ${host} is at (5000, 3000) mm. It has 4000 x 2500 containing (2500, 2250), in mm.`);
      const none = await script(one, (ctx) => { building.removeOpening(ctx, { host, at: point(2500, 3000) }); });
      expect(holes(none)).toEqual([]);
      expect(measureElement(none.elements, none.elements[host]!)?.values["qto.area"]).toBe(measureElement(start.elements, start.elements[host]!)?.values["qto.area"]);
      await expect(script(none, (ctx) => { building.removeOpening(ctx, { host, at: point(2500, 3000) }); })).rejects.toThrow(/It has none/);
    });

    it("suggests a point inside the L, even when its box center would close a different opening", async () => {
      const two = await script(await saved(), (ctx) => {
        add(ctx, { points: L.map(([x, y]) => point(x, y)) });
        add(ctx, { center: point(4000, 2250), width: units.mm(200), depth: units.mm(200) });
      });
      await expect(script(two, (ctx) => { building.removeOpening(ctx, { host, at: point(5000, 3000) }); })).rejects.toThrow(
        "4000 x 2500 containing (2500, 2250); 200 x 200 centered at (4000, 2250)",
      );
      const one = await script(two, (ctx) => { building.removeOpening(ctx, { host, at: point(2500, 2250) }); });
      expect(holes(one)).toEqual([holes(two)[1]]);
    });

    it("refuses corners with a size, and corners that cross", async () => {
      const start = await saved();
      const points = L.map(([x, y]) => point(x, y));
      await expect(script(start, (ctx) => { add(ctx, { points, diameter: units.mm(300) }); })).rejects.toThrow(/points alone/);
      await expect(script(start, (ctx) => { add(ctx, { width: units.mm(300), depth: units.mm(300) }); })).rejects.toThrow(/center and size, or its points/);
    });

    it("refuses, at the preview, corners that cross, leave the edge or meet another opening", async () => {
      const start = await saved();
      const refused = (...shapes: readonly (readonly (readonly [number, number])[])[]) => script(start, (ctx) => { for (const shape of shapes) add(ctx, { points: shape.map(([x, y]) => point(x, y)) }); });
      await expect(refused([[1000, 1000], [3000, 3000], [3000, 1000], [1000, 2000]])).rejects.toThrow(/crosses or touches itself/);
      await expect(refused([[11_000, 1000], [13_000, 1000], [11_000, 3000]])).rejects.toThrow(/strictly inside the outline/);
      await expect(refused(L, [[2500, 3000], [5000, 3000], [5000, 5000]])).rejects.toThrow(/holes 1 and 2 overlap/);
      // In the L's notch, clear of it, a second opening is fine.
      expect(holes(await refused(L, [[4000, 2500], [5000, 2500], [4000, 3500]]))).toHaveLength(2);
    });

    it("closes none where a saved host has two at the point, and lists them", async () => {
      const start = await script(await saved(), (ctx) => { add(ctx, { center: point(4000, 2000), width: units.mm(2000), depth: units.mm(1000) }); });
      // Written before holes were checked: a small one inside the first.
      const el = start.elements[host]!;
      const [ring] = holes(start);
      const nested = [...holes(start), ring!.map(({ x, y }) => ({ x: 4000 + (x - 4000) / 2, y: 2000 + (y - 2000) / 2 }))];
      const old = { ...el, ...("holes" in el ? { holes: nested } : {}), ...("placement" in el && el.placement ? { placement: { ...el.placement, holes: nested } } : {}) } as unknown as BimElement;
      const model = { ...start, elements: { ...start.elements, [host]: old } };
      await expect(script(model, (ctx) => { building.removeOpening(ctx, { host, at: point(4000, 2000) }); })).rejects.toThrow(`2 openings in ${host} are at (4000, 2000) mm: give a point that only one of them is over. They are 2000 x 1000 centered at (4000, 2000); 1000 x 500 centered at (4000, 2000), in mm.`);
    });
  });

  it("names the door whose opening a point is in, and leaves it", async () => {
    const made = defineScript({
      kind: "layout", reads: { levels: true, kinds: ["wall", "opening"] }, parameters: {},
      run: (ctx) => {
        const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
        const wall = building.wall(ctx, { id: "wall", level, from: point(0, 0), to: point(6000, 0), thickness: units.mm(200), height: units.mm(3000) });
        building.door(ctx, { id: "door", wall, along: units.mm(2000), width: units.mm(900), height: units.mm(2100), mark: "101" });
        const close = (x: number, y = 0) => { try { building.removeOpening(ctx, { host: wall, at: point(x, y) }); return "closed"; } catch (e) { return (e as Error).message; } };
        // In the door, at the wall's face, 5 m from the wall in front of the door, just off its face, and further along the wall.
        ctx.report("said", [close(2000), close(2000, 100), close(2000, 5000), close(2000, -150), close(5000)]);
      },
    });
    const empty: ModelState = { modelId: "wall", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await runScript(made, { slice: sliceModel(empty, made.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:wall-opening" });
    expect(out).toMatchObject({ kind: "edits", report: [{ label: "said", value: [
      ...["2000, 0", "2000, 100"].map((where) => expect.stringMatching(new RegExp(`^The opening in \\S+ at \\(${where}\\) mm belongs to door 101 \\(\\S+\\)\\. Delete or move that element, and its opening goes with it\\.$`))),
      ...[1, 2, 3].map(() => expect.stringMatching(/^\S+ is a wall\. Give the id of a floor slab or a roof\.$/)),
    ] }] });
  });

  it("says which of the two cuts takes a slab and which a roof, and keeps an opening inside the roof", async () => {
    const model = await drawn("flat");
    const at = { center: point(500, 500), width: units.mm(200), depth: units.mm(200) };
    await expect(script(model, (ctx) => { building.floorOpening(ctx, { floor: "roof", ...at }); })).rejects.toThrow(/building\.roofOpening/);
    await expect(script(model, (ctx) => { building.wallOpening(ctx, { wall: "roof", along: units.mm(3000), width: units.mm(500), height: units.mm(500) }); })).rejects.toThrow(/building\.roofOpening/);
    await expect(script(model, (ctx) => { building.roofOpening(ctx, { roof: "slab", ...at }); })).rejects.toThrow(/building\.floorOpening/);
    await expect(cut(model, { center: point(0, 500), width: units.mm(200), depth: units.mm(200) })).rejects.toThrow(/inside the outline/);
  });
});
