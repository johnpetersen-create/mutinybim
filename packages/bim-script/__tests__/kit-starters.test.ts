/**
 * @jest-environment node
 *
 * Building-type starters (#2264): a rule table whose every rule says where it
 * came from, the person's values over the rules, and a trace of which one set
 * each value written. The warehouse example is the first starter.
 */
import { DEFAULT_SETTINGS, evaluateFormSchedule, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type Wall } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { BUILDING_STARTER_BAYS, BUILDING_STARTER_CLEAR_HEIGHT_FT, BUILDING_STARTER_ORIGIN_FT, BUILDING_STARTER_PREFIX, showcaseBuildingStarter } from "@permitzip/bim-first-party/seed";
import { STARTER_TRACE_KEY, STARTER_TRACE_FORM } from "@permitzip/bim-pack-architecture";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, resolveValues, runScript, sliceModel, starters, units, type ScriptContext, type ScriptDefinition } from "../src";
import warehouse from "../examples/warehouse-bay-starter";
import housingUnit from "../examples/housing-unit-starter";
import classroom from "../examples/classroom-starter";

beforeAll(() => { installFirstPartyAddOns(); });

const FEATURES = Object.values(PROTOCOL_FEATURES);
const EMPTY: ModelState = { modelId: "starter", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function apply(start: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model = start;
    for (const command of commands) {
      const r = executeCommand(model, command);
      if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
      model = { ...r.model, revision: (model.revision + 1) as Revision };
    }
    return model;
  });
}

async function run(def: ScriptDefinition, model: ModelState, values: Record<string, unknown> = {}, reads = def.manifest.reads) {
  const out = await runScript(def, { slice: sliceModel(model, reads, [], FEATURES), values: resolveValues(def.manifest, values as never), scriptHash: "sha256:starter" });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return { out, model: apply(model, out.batches.flatMap((b) => b.commands)), report: (label: string) => out.report?.find((r) => r.label === label)?.value as never };
}

const layout = (body: (ctx: ScriptContext) => void, reads: ScriptDefinition["manifest"]["reads"] = { levels: true }) => defineScript({ kind: "layout", reads, parameters: {}, run: body });
const level = { id: "L1", name: "Level 1", elevation: units.mm(0) };

/** The model's own elements: the run's Storybook note (a determination) has an id of its own each run. */
const built = (m: ModelState) => Object.fromEntries(Object.entries(m.elements).filter(([, e]) => e.kind !== "determination"));

type Line = { element: string; field: string; value: string; from: string; basis: string };
type Rule = { rule: string; from: string; value: string; set: number; overridden?: true };

describe("the warehouse starter", () => {
  it.each([1, 2])("keeps the office in the first bay even without a room record (%i bays)", async (bays) => {
    await expect(run(warehouse, EMPTY, { bays, bayWidth: units.ft(15), officeRoom: false }))
      .rejects.toThrow(/bayWidth.*office.*first bay/);
  });

  it("checks the partition against the end wall only when the office is in the last bay", async () => {
    // A single bay leaves 6 inches between wall axes. Half of each wall takes 6.5 inches.
    await expect(run(warehouse, EMPTY, { bays: 1, bayWidth: units.in(246), officeRoom: false }))
      .rejects.toThrow(/bayWidth.*office/);
    const { model } = await run(warehouse, EMPTY, { bays: 2, bayWidth: units.ft(20), officeRoom: false });
    expect(model.elements["wh-office-wall-east-1"]?.kind).toBe("wall");
    expect(model.elements["wh-office"]).toBeUndefined();
  });

  it("checks that the shell is tall enough for the dock doors and office walls", async () => {
    await expect(run(warehouse, EMPTY, { clearHeight: units.ft(9), officeRoom: false }))
      .rejects.toThrow(/clearHeight.*dock doors.*office walls/);
  });

  it("traces every value it writes once, from the rule unless the person gave it", async () => {
    const { model, report } = await run(warehouse, EMPTY);
    const trace = report("Rule trace") as Line[];
    const keys = trace.map((t) => `${t.element}.${t.field}`);
    expect(new Set(keys).size).toBe(keys.length);
    // 4 bays: 8 bay walls + 2 end walls + 2 office walls, 4 dock doors + 1 office door, 3 columns, 1 room.
    expect(trace.filter((t) => t.field === "height" && t.from === "bay.clear_height")).toHaveLength(10 + 3);
    expect(trace.every((t) => t.from !== "given")).toBe(true);
    // Every stamped element is in the trace, and every traced element carries a stamp.
    const stamped = Object.values(model.elements).filter((e) => (e as { values?: Record<string, unknown> }).values?.[STARTER_TRACE_KEY] !== undefined).map((e) => e.id).sort();
    expect(stamped).toEqual([...new Set(trace.map((t) => t.element))].sort());
    expect(trace.find((t) => t.field === "use")).toMatchObject({ element: "wh-office", value: "office_space", from: "office.use", basis: "rule_of_thumb" });
    expect(trace.find((t) => t.from === "dock.door_width")?.basis).toBe("assumed");
  });

  it("a given clear height beats the firm's rule, and says so", async () => {
    const { model, report } = await run(warehouse, EMPTY, { clearHeight: units.ft(36) });
    const trace = report("Rule trace") as Line[];
    const heights = trace.filter((t) => t.from === "given");
    expect(heights).toHaveLength(13);
    expect(heights.every((t) => t.field === "height" && t.basis === "selected")).toBe(true);
    expect((model.elements["wh-dock-wall-1-1"] as Wall).height).toBeCloseTo(units.in_(units.ft(36), "mm"), 6);
    const rules = report("Rules") as Rule[];
    expect(rules.find((r) => r.rule === "bay.clear_height")).toMatchObject({ from: "given", set: 13, overridden: true });
    expect(rules.find((r) => r.rule === "bay.width")).toMatchObject({ from: "firm", set: 8 });
  });

  it("builds the same model twice; a changed clear height changes only the heights it set and their stamps", async () => {
    const a = (await run(warehouse, EMPTY)).model;
    const b = (await run(warehouse, EMPTY)).model;
    expect(JSON.stringify(built(b))).toBe(JSON.stringify(built(a)));
    const c = (await run(warehouse, EMPTY, { clearHeight: units.ft(36) })).model;
    expect(Object.keys(built(c)).sort()).toEqual(Object.keys(built(a)).sort());
    const changed: Record<string, string[]> = {};
    for (const id of Object.keys(built(a))) {
      const before = a.elements[id] as unknown as Record<string, unknown>;
      const after = c.elements[id] as unknown as Record<string, unknown>;
      const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      if (keys.length) changed[id] = keys.sort();
    }
    const tall = Object.keys(changed).sort();
    expect(tall).toEqual([
      ...[1, 2, 3, 4].flatMap((i) => [`wh-back-wall-${i}-1`, `wh-dock-wall-${i}-1`]), "wh-column-b2", "wh-column-b3", "wh-column-b4", "wh-end-wall-east-1", "wh-end-wall-west-1",
    ].sort());
    for (const keys of Object.values(changed)) expect(keys).toEqual(["height", "values"]);
  });
});

describe("starters.rules", () => {
  it("refuses a rule with no source, an unknown source, a code rule with no citation, a repeated id and a zero length", () => {
    expect(() => starters.rules([{ id: "bay.width", value: units.ft(40) } as never])).toThrow(/bay\.width has no source/);
    expect(() => starters.rules([{ id: "bay.width", value: units.ft(40), source: "" } as never])).toThrow(/has no source/);
    expect(() => starters.rules([{ id: "bay.width", value: units.ft(40), source: "guess" } as never])).toThrow(/isn't one of firm, code, rule_of_thumb/);
    expect(() => starters.rules([{ id: "office.use", value: "office_space", source: "code" }])).toThrow(/needs the citation/);
    expect(() => starters.rules([{ id: "a", value: 1, source: "firm" }, { id: "a", value: 2, source: "firm" }])).toThrow(/a is in the table twice/);
    expect(() => starters.rules([{ id: "bay.width", value: units.ft(0), source: "firm" }])).toThrow(/more than zero/);
    expect(() => starters.rules([{ id: "Bay Width", value: 1, source: "firm" }])).toThrow(/lower case words/);
    expect(() => starters.rules([])).toThrow(/at least one rule/);
    expect(starters.rules([{ id: "bay.width", value: units.ft(40), source: "firm" }]).rules[0]).toEqual({ id: "bay.width", value: 12192, kind: "length", source: "firm" });
  });
});

describe("starters.begin", () => {
  const rules = starters.rules([
    { id: "wall.height", value: units.mm(3000), source: "firm" },
    { id: "office.use", value: "office_space", source: "code", cite: "Example table 1, 2021 edition" },
  ]);
  const wallAnd = (given: Record<string, unknown>, after: (ctx: ScriptContext, s: ReturnType<typeof starters.begin>, wall: string) => void = () => {}) => layout((ctx) => {
    const s = starters.begin(ctx, { starter: "test_starter", rules, given: given as never });
    const l = building.level(ctx, level);
    const wall = building.wall(ctx, { id: "w", level: l, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(4000), y: units.mm(0) }, height: s.value("wall.height") as never, thickness: units.mm(200) });
    s.set(wall, "height", "wall.height");
    after(ctx, s, wall);
    ctx.report("trace", s.finish().trace.map((t) => [t.field, t.from, t.text]));
  });

  it("preserves the first session in both the script and the live schedule", async () => {
    const first = (await run(wallAnd({}), EMPTY)).model;
    const wall = Object.values(first.elements).find((e) => e.kind === "wall");
    if (!wall) throw new Error("The first session did not create the wall.");
    const addThickness = (starter: string) => layout((ctx) => {
      const session = starters.begin(ctx, { starter, rules: starters.rules([{ id: "given", value: units.mm(200), source: "firm" }]) });
      session.set(wall.id, "thickness", "given");
      session.finish();
      ctx.report("fields", starters.read(ctx).entries.map((e) => e.field).sort());
    }, { all: true });
    await expect(run(addThickness("another"), first)).rejects.toThrow(/already has a trace/);
    const second = await run(addThickness("test_starter"), first);
    expect(second.report("fields")).toEqual(["height", "thickness"]);
    if (!STARTER_TRACE_FORM.template) throw new Error("The starter trace needs its schedule template");
    const form = evaluateFormSchedule(second.model, { kind: STARTER_TRACE_FORM.kind, template: STARTER_TRACE_FORM.template });
    expect(form.grid.rows.map((row) => row.slice(0, 2))).toEqual([["given", "FIRM"], ["wall.height", "FIRM"]]);
  });

  it("an omitted or undefined given value uses the rule; an empty or zero one is refused, not read as omitted", async () => {
    expect((await run(wallAnd({}), EMPTY)).report("trace")).toEqual([["height", "wall.height", `9'-10 1/8"`]]);
    expect((await run(wallAnd({ "wall.height": undefined }), EMPTY)).report("trace")).toEqual([["height", "wall.height", `9'-10 1/8"`]]);
    expect((await run(wallAnd({ "wall.height": units.mm(2500) }), EMPTY)).report("trace")).toEqual([["height", "given", `8'-2 7/16"`]]);
    await expect(run(wallAnd({ "wall.height": units.mm(0) }), EMPTY)).rejects.toThrow(/more than zero/);
    await expect(run(wallAnd({ "office.use": "" }), EMPTY)).rejects.toThrow(/office\.use is empty/);
    await expect(run(wallAnd({ "wall.height": null }), EMPTY)).rejects.toThrow(/is null/);
    await expect(run(wallAnd({ "wall.height": 2500 }), EMPTY)).rejects.toThrow(/a number, and the rule it overrides is a length/);
  });

  it("refuses a field traced twice, a value the model doesn't hold, an unknown id and a field the element hasn't got", async () => {
    await expect(run(wallAnd({}, (_c, s, w) => s.set(w, "height", "wall.height")), EMPTY)).rejects.toThrow(/already traced/);
    await expect(run(wallAnd({}, (_c, s) => s.value("nope")), EMPTY)).rejects.toThrow(/no rule or given value "nope". It has office\.use, wall\.height/);
    await expect(run(wallAnd({}, (_c, s, w) => s.set(w, "use", "office.use")), EMPTY)).rejects.toThrow(/wall, which has no use/);
    await expect(run(wallAnd({}, (_c, s, w) => s.set(w, "thickness", "office.use")), EMPTY)).rejects.toThrow(/thickness is a length, and office\.use is words/);
    const lying = layout((ctx) => {
      const s = starters.begin(ctx, { starter: "test_starter", rules });
      const wall = building.wall(ctx, { id: "w", level: building.level(ctx, level), from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(4000), y: units.mm(0) }, height: units.mm(2800), thickness: units.mm(200) });
      s.set(wall, "height", "wall.height");
      s.finish();
    });
    await expect(run(lying, EMPTY)).rejects.toThrow(/w-1's height is 9'-2 1\/4" in the model, but the trace says wall\.height set it to 9'-10 1\/8"/);
  });
});

describe("starters.read", () => {
  const read = layout((ctx) => {
    const r = starters.read(ctx);
    ctx.report("read", { rows: r.rows.map(({ key, set, asWritten, changed, unreadable }) => ({ key, set, asWritten, changed, unreadable })), problems: r.problems, totals: r.totals });
  }, { all: true });
  type Read = { rows: { key: string; set: number; asWritten: number; changed: number; unreadable: number }[]; problems: { elementId: string; problem: string }[]; totals: { fields: number; changed: number } };

  it("says which traced values someone has changed since, and reports a stamp it can't read instead of dropping it", async () => {
    const built = (await run(warehouse, EMPTY)).model;
    const clean = (await run(read, built)).report("read") as Read;
    expect(clean.totals.changed).toBe(0);
    expect(clean.rows.find((r) => r.key === "bay.clear_height")).toMatchObject({ set: 13, asWritten: 13, changed: 0 });
    const edited = apply(built, [
      { type: "set_element_placement", elementId: "wh-dock-wall-2-1", placement: (built.elements["wh-dock-wall-2-1"] as Wall).placement as never, heightMm: 9000 },
      { type: "set_element_values", elementIds: ["wh-column-b2"], values: { [STARTER_TRACE_KEY]: "{not json" } },
    ]);
    const after = (await run(read, edited)).report("read") as Read;
    expect(after.rows.find((r) => r.key === "bay.clear_height")).toMatchObject({ set: 12, asWritten: 11, changed: 1 });
    expect(after.problems).toEqual([{ elementId: "wh-column-b2", problem: "its starter trace isn't valid JSON" }]);
  });

  it("refuses a partial read rather than take it for the whole model, and an empty starter name", async () => {
    const built = (await run(warehouse, EMPTY)).model;
    const partial = layout((ctx) => { starters.read(ctx); }, { ids: ["wh-dock-wall-1-1"] });
    await expect(run(partial, built)).rejects.toThrow(/reads only part of the model/);
    const empty = layout((ctx) => { starters.read(ctx, { starter: "" }); }, { all: true });
    await expect(run(empty, built)).rejects.toThrow(/isn't a starter name/);
  });
});

describe("the Showcase's A-1120 warehouse", () => {
  it("is what the example builds with the Showcase's values: the same ids, geometry and stamps", async () => {
    const base = apply(EMPTY, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
    const ran = (await run(warehouse, base, {
      bays: BUILDING_STARTER_BAYS, clearHeight: units.ft(BUILDING_STARTER_CLEAR_HEIGHT_FT), originX: units.ft(BUILDING_STARTER_ORIGIN_FT), originY: units.ft(BUILDING_STARTER_ORIGIN_FT), prefix: BUILDING_STARTER_PREFIX, officeRoom: false,
    })).model;
    const seeded = apply(base, showcaseBuildingStarter());
    const round = (_k: string, v: unknown) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v);
    const shape = (m: ModelState) => Object.fromEntries(Object.entries(built(m)).map(([id, e]) => {
      const { version: _v, authoredRev: _a, ...rest } = e as unknown as Record<string, unknown>;
      const values = rest.values as Record<string, unknown> | undefined;
      const stamp = values?.[STARTER_TRACE_KEY];
      return [id, JSON.parse(JSON.stringify({ ...rest, ...(values ? { values: { ...values, ...(typeof stamp === "string" ? { [STARTER_TRACE_KEY]: JSON.parse(stamp) } : {}) } } : {}) }, round))];
    }));
    expect(shape(seeded)).toEqual(shape(ran));
  });
});

describe("the housing unit starter", () => {
  it("builds 4 rooms, walls, doors, windows, floor and ceiling with a complete rule trace", async () => {
    const { model, report } = await run(housingUnit, EMPTY);
    const spaces = Object.values(model.elements).filter((e) => e.kind === "space");
    expect(spaces.map((s) => s.name).sort()).toEqual(["Bath", "Bedroom", "Entry", "Living / Kitchen"]);
    expect(Object.values(model.elements).filter((e) => e.kind === "wall")).toHaveLength(12);
    expect(Object.values(model.elements).filter((e) => e.kind === "opening" && e.openingType === "door")).toHaveLength(4);
    expect(Object.values(model.elements).filter((e) => e.kind === "opening" && e.openingType === "window")).toHaveLength(3);
    expect(Object.values(model.elements).filter((e) => e.kind === "slab")).toHaveLength(1);
    expect(Object.values(model.elements).filter((e) => e.kind === "ceiling")).toHaveLength(1);

    const trace = report("Rule trace") as (Line & { source: string })[];
    expect(trace.length).toBeGreaterThan(30);
    expect(trace.find((t) => t.field === "use")).toMatchObject({ element: "hu-entry", value: "corridor", from: "entry.use", source: "code" });
    expect(trace.find((t) => t.element === "hu-floor" && t.field === "thickness")).toMatchObject({ from: "slab.thickness", source: "rule_of_thumb", basis: "assumed" });
    expect(trace.find((t) => t.element === "hu-ceiling" && t.field === "height")).toMatchObject({ from: "unit.ceiling_height", source: "firm" });
  });

  it("honors person-given overrides, auto-clears populated models, and is deterministic", async () => {
    const a = (await run(housingUnit, EMPTY)).model;
    const b = (await run(housingUnit, EMPTY)).model;
    expect(JSON.stringify(built(b))).toBe(JSON.stringify(built(a)));

    const overridden = await run(housingUnit, EMPTY, { livingWidth: units.ft(18), ceilingHeight: units.ft(9.5) });
    const rules = overridden.report("Rules") as Rule[];
    expect(rules.find((r) => r.rule === "living.width")).toMatchObject({ from: "given", overridden: true });
    expect(rules.find((r) => r.rule === "unit.ceiling_height")).toMatchObject({ from: "given", overridden: true });

    // Running on a model with existing geometry auto-offsets clear of (0, 0).
    const populated = (await run(housingUnit, a, { prefix: "hu2" })).model;
    const w2 = populated.elements["hu2-corridor-wall-west-1"] as Wall;
    expect(w2.start.x).toBeLessThan(-100_000);
    await expect(run(housingUnit, EMPTY, { bedroomWidth: units.ft(5) })).rejects.toThrow(/Increase bedroomWidth/);
  });
});

describe("the classroom starter", () => {
  it("builds a classroom bay with coat/storage alcove and building.spaceUses citations", async () => {
    const { model, report } = await run(classroom, EMPTY);
    const spaces = Object.values(model.elements).filter((e) => e.kind === "space");
    expect(spaces.map((s) => s.name).sort()).toEqual(["Classroom (Age 9+)", "Coat / Storage Alcove"]);
    expect(Object.values(model.elements).filter((e) => e.kind === "wall")).toHaveLength(7);
    expect(Object.values(model.elements).filter((e) => e.kind === "opening" && e.openingType === "door")).toHaveLength(2);
    expect(Object.values(model.elements).filter((e) => e.kind === "opening" && e.openingType === "window")).toHaveLength(3);
    expect(Object.values(model.elements).filter((e) => e.kind === "slab")).toHaveLength(1);
    expect(Object.values(model.elements).filter((e) => e.kind === "ceiling")).toHaveLength(2);

    const trace = report("Rule trace") as (Line & { source: string })[];
    expect(trace.find((t) => t.element === "cr-classroom" && t.field === "use")).toMatchObject({ value: "classroom_9_plus", source: "code" });
    expect(trace.find((t) => t.element === "cr-alcove" && t.field === "use")).toMatchObject({ value: "storage", source: "code" });
    const spaceUses = report("Space uses") as { classroom: { id: string; occupantsPer1000Ft2: number; cite: string }; alcove: { id: string; cite: string } };
    expect(spaceUses.classroom).toMatchObject({ id: "classroom_9_plus", occupantsPer1000Ft2: 35, cite: expect.stringMatching(/IMC 2021/) });
    expect(spaceUses.alcove).toMatchObject({ id: "storage", cite: expect.stringMatching(/IMC 2021/) });
  });

  it("supports ages_5_8, optional alcove omission, overrides, and populated-model placement", async () => {
    const noAlcove = await run(classroom, EMPTY, { ageGroup: "ages_5_8", includeAlcove: false, classroomWidth: units.ft(32) });
    expect(Object.values(noAlcove.model.elements).filter((e) => e.kind === "space").map((s) => s.name)).toEqual(["Classroom (Ages 5-8)"]);
    expect(Object.values(noAlcove.model.elements).filter((e) => e.kind === "wall")).toHaveLength(4);
    const rules = noAlcove.report("Rules") as Rule[];
    expect(rules.find((r) => r.rule === "classroom.width")).toMatchObject({ from: "given", overridden: true });
    expect(rules.find((r) => r.rule === "classroom.use")).toMatchObject({ from: "code", value: "classroom_5_8" });

    const populated = (await run(classroom, noAlcove.model, { prefix: "cr2" })).model;
    const w2 = populated.elements["cr2-corridor-wall-1"] as Wall;
    expect(w2.start.x).toBeLessThan(-100_000);
    await expect(run(classroom, EMPTY, { classroomWidth: units.ft(12) })).rejects.toThrow(/Increase classroomWidth/);
  });
});

describe("starters.unconfirmedValues", () => {
  const checkScript = (spec: Record<string, unknown> = {}) => layout((ctx) => {
    ctx.report("unconfirmed", starters.unconfirmedValues(ctx, spec as never));
  }, { all: true });

  it("lists rule_of_thumb/assumed values while excluding given/firm/code and human edits", async () => {
    const builtModel = (await run(housingUnit, EMPTY)).model;
    const before = (await run(checkScript({ starter: "housing_unit" }), builtModel)).report("unconfirmed") as {
      items: { elementId: string; starter: string; field: string; key: string; source: string; basis: { maturity: string } }[];
      totals: { total: number; byStarter: Record<string, number>; bySource: Record<string, number> };
    };
    expect(before.totals.total).toBeGreaterThan(0);
    expect(before.totals.byStarter).toEqual({ housing_unit: before.totals.total });
    expect(before.totals.bySource).toEqual({ rule_of_thumb: before.totals.total });
    expect(before.items.every((i) => i.source === "rule_of_thumb" && i.basis.maturity === "assumed")).toBe(true);
    expect(before.items.some((i) => i.key === "slab.thickness")).toBe(true);
    expect(before.items.some((i) => i.key === "unit.ceiling_height" || i.key === "entry.use")).toBe(false);

    // Edit one partition wall's thickness away from the 5 in. (127 mm) rule of thumb -> no longer flagged.
    const partWall = builtModel.elements["hu-partition-bath-north-1"] as Wall;
    const edited = apply(builtModel, [{ type: "set_element_thickness", elementIds: [partWall.id], thicknessMm: 152 }]);
    const after = (await run(checkScript({ starter: "housing_unit" }), edited)).report("unconfirmed") as typeof before;
    expect(after.totals.total).toBe(before.totals.total - 1);
    expect(after.items.some((i) => i.elementId === partWall.id && i.field === "thickness")).toBe(false);
  });

  it("refuses partial reads, unknown options, and invalid filters", async () => {
    const builtModel = (await run(classroom, EMPTY)).model;
    const partial = layout((ctx) => { starters.unconfirmedValues(ctx); }, { ids: ["cr-corridor-wall-1"] });
    await expect(run(partial, builtModel)).rejects.toThrow(/reads only part of the model/);
    await expect(run(checkScript({ starter: "" }), builtModel)).rejects.toThrow(/isn't a starter name/);
    await expect(run(checkScript({ sources: ["guess"] }), builtModel)).rejects.toThrow(/unknown source/);
    await expect(run(checkScript({ nope: true }), builtModel)).rejects.toThrow(/nope/);
  });
});
