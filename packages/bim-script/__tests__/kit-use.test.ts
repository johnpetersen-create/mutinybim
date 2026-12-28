/**
 * @jest-environment node
 *
 * `use`: a script lists what people can use in a walk, changes it on an
 * ordinary door or on every door of a type, and tries it out with no viewer.
 */
import { DEFAULT_SETTINGS, ELEMENT_TYPES_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_PART_MECHANISM_1_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_INTERACTIONS_3_FEATURE, PARTS_INTERACTIONS_FEATURE, PARTS_PACK_VALUES_FEATURE, PARTS_BEHAVIORS_FEATURE, usablesOf, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, equipment, parts, runScript, searchReference, sliceModel, units, use, type ScriptContext } from "../src";

beforeAll(() => { installFirstPartyAddOns(); });

it.each(["door hardware", "inside lever", "mortise lock"])("finds the working door for %s", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("work-door-hardware");
});

const EMPTY: ModelState = { modelId: "kit-use", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const mm = units.mm;

function apply(start: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const r = executeCommand(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return { ...r.model, revision: (model.revision + 1) as Revision };
  }, start));
}

async function run(start: ModelState, work: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: work });
  return runScript(script, { slice: sliceModel(start, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENT_TYPES_FEATURE, GEOMETRY_PART_MECHANISM_1_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_INTERACTIONS_FEATURE, PARTS_INTERACTIONS_3_FEATURE, PARTS_PACK_VALUES_FEATURE, PARTS_BEHAVIORS_FEATURE]), values: {}, scriptHash: "sha256:kit-use" });
}

/** Two doors in one wall, saved. */
async function doors(work: (ctx: ScriptContext, a: string, b: string) => void = () => {}) {
  const out = await run(EMPTY, (ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: mm(0) });
    const wall = building.wall(ctx, { id: "wall", level, thickness: mm(150), height: mm(2700), from: { x: mm(0), y: mm(0) }, to: { x: mm(6000), y: mm(0) } });
    const [a, b] = [1500, 4500].map((at, i) => building.door(ctx, { wall, id: `door-${i + 1}`, along: mm(at), width: mm(914), height: mm(2134), mark: `D-${i + 1}` }));
    if (!a || !b) throw new Error("two doors");
    work(ctx, a, b);
  });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return apply(EMPTY, out.batches.flatMap((batch) => batch.commands));
}

it("lists ordinary doors, and a setting is saved with the model and read back", async () => {
  let listed: ReturnType<typeof use.list> = [];
  const model = await doors((ctx, a, b) => {
    use.set(ctx, a, { returnAfterSeconds: 2, name: "Vault" });
    use.set(ctx, b, { byHand: false, hears: "vault" });
    listed = use.list(ctx);
  });
  expect(listed).toMatchObject([
    { element: "door-1", mark: "D-1", use: "door", name: "Vault", trigger: "use", states: ["Closed", "Open"], returnAfterSeconds: 2 },
    { element: "door-2", mark: "D-2", trigger: "signal", hears: "vault" },
  ]);
  expect(usablesOf(model.elements, "door-1")[0]).toMatchObject({ name: "Vault", returnAfterSeconds: 2 });
  const cleared = await run(model, (ctx) => use.set(ctx, "door-1", { name: null }));
  if (cleared.kind !== "edits") throw new Error(JSON.stringify(cleared));
  const after = apply(model, cleared.batches.flatMap((batch) => batch.commands));
  expect(usablesOf(after.elements, "door-1")[0]).toMatchObject({ name: "Door", returnAfterSeconds: 2 });
});

it("plays what people would do, and saves nothing", async () => {
  const model = await doors((ctx, a, b) => {
    use.set(ctx, a, { sends: "both" });
    use.set(ctx, b, { hears: "both", returnAfterSeconds: 1 });
  });
  let first: ReturnType<typeof use.play> | undefined;
  let second: ReturnType<typeof use.play> | undefined;
  const out = await run(model, (ctx) => {
    first = use.play(ctx, [{ element: "door-1", to: "Open", wait: 0.5 }]);
    second = use.play(ctx, [{ element: "door-1", wait: 5 }]);
    ctx.report("done", 1);
  });
  expect(first?.events).toEqual([
    { element: "door-1", use: "door", value: 1, state: "Open", cause: "used" },
    { element: "door-2", use: "door", value: 1, state: "Open", cause: "signal" },
  ]);
  expect(second?.changed).toEqual([{ element: "door-1", use: "door", value: 1, state: "Open" }]);
  expect(out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).toEqual([]);
});

it("gives back what a part's formulas say where the steps leave it, and works one placed part and not the next", async () => {
  const model = await doors((ctx) => {
    const press = parts.part("Press", { type: "Lever press", category: "generic" });
    for (const name of ["down", "drop"]) press.instanceParam(name, { label: name, kind: "number", min: 0, max: 1, default: 0 });
    press.instanceParam("travel", { label: "Travel", kind: "length", formula: "40*drop" });
    press.instanceParam("share", { label: "Share", kind: "number", formula: "1/(1-down)" });
    for (const id of ["arm", "ram"]) press.box({ length: mm(100), width: mm(100), height: mm(100) }, { id, base: mm(id === "arm" ? 300 : 100) });
    press.mechanism({
      bodies: [{ id: "arm", name: "Arm", features: ["arm"] }, { id: "ram", name: "Ram", features: ["ram"] }],
      joints: [["arm", "10*down"], ["ram", "-travel"]].map(([child = "", formula = ""]) => ({ kind: "prismatic" as const, id: `${child}_joint`, name: child, parent: "ground", child, axis: { at: { x: 0, y: 0, z: 0 }, along: "z" as const }, value: { formula } })),
      closures: [],
    });
    const goes = (name: string) => [{ name: "Up", values: { [name]: 0 } }, { name: "Down", values: { [name]: 1 } }];
    press.interaction({ id: "arm", name: "Arm", trigger: "use", body: "arm", moves: ["ram"], seconds: 0.2, returnAfterSeconds: 0.2, states: goes("down") });
    press.interaction({ id: "ram", name: "Ram", trigger: "signal", body: "ram", seconds: 1, states: goes("drop") });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "acme.press", definition: press.build() }] });
    for (const id of ["press-1", "press-2"]) equipment.place(ctx, { id, level: "L1", type: "acme.press", at: { x: mm(1500), y: mm(3000) }, mark: id });
  });
  let half: ReturnType<typeof use.play> | undefined, whole: ReturnType<typeof use.play> | undefined;
  await run(model, (ctx) => {
    half = use.play(ctx, [{ element: "press-1", wait: 0.5 }]);
    whole = use.play(ctx, [{ element: "press-1", wait: 2 }]);
    ctx.report("done", 1);
  });
  expect(half?.values["press-1"]?.travel).toBeCloseTo(20, 6);
  expect(whole?.values).toEqual({ "press-1": { down: 0, drop: 1, travel: 40, share: 1 } });
  // A formula with no answer where the part stands is left out, and stops nothing.
  await run(model, (ctx) => { half = use.play(ctx, [{ element: "press-1", wait: 0.3 }]); ctx.report("done", 1); });
  expect(half?.values["press-1"]).toEqual({ down: 1, drop: expect.any(Number), travel: expect.any(Number) });
});

it.each<[string, (ctx: ScriptContext, wall: string) => void, RegExp]>([
  ["a wall", (ctx, wall) => use.play(ctx, [{ element: wall }]), /nothing a person can use on/],
  ["something that isn't there", (ctx) => use.play(ctx, [{ element: "gone" }]), /no element \\?"gone/],
  ["a state it hasn't got", (ctx) => use.play(ctx, [{ element: "door-1", to: "Ajar" }]), /no state "Ajar".*Closed, Open/],
  ["a use it hasn't got", (ctx) => use.play(ctx, [{ element: "door-1", use: "bell" }]), /D-1 has no use "bell".*door/],
  ["nothing to change", (ctx) => use.set(ctx, "door-1", {}), /name something to change/],
  ["a setting on a wall", (ctx, wall) => use.set(ctx, wall, { name: "Wall" }), /nothing/i],
  ["too long a wait to go back", (ctx) => use.set(ctx, "door-1", { returnAfterSeconds: 9999 }), /0 to 600/],
])("says what to write instead of %s", async (_why, work, message) => {
  const model = await doors();
  const wall = Object.values(model.elements).find((el) => el.kind === "wall");
  if (!wall) throw new Error("no wall");
  const out = await run(model, (ctx) => work(ctx, wall.id)).then(JSON.stringify, (err: unknown) => String(err));
  expect(out).toMatch(message);
});

it("ties a placed part to a door, stops one going along, and says who goes", async () => {
  const model = await doors((ctx) => {
    const sign = parts.part("Sign", { type: "Sign", category: "generic" });
    sign.box({ length: mm(200), width: mm(10), height: mm(100) }, { id: "plate" });
    sign.rides({ body: "plate", piece: "leaf" });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "acme.sign", definition: sign.build() }] });
    for (const id of ["sign-1", "sign-2"]) equipment.place(ctx, { id, level: "L1", type: "acme.sign", at: { x: mm(1500), y: mm(3000) }, height: mm(1000), mark: id });
    use.ride(ctx, "sign-1", { on: "door-1" });
  });
  let went: ReturnType<typeof use.riders> = [];
  const read = await run(model, (ctx) => { went = use.riders(ctx, "door-1"); ctx.report("done", 1); });
  expect(read.kind).not.toBe("stopped");
  expect(went).toEqual([{ element: "sign-1", mark: "sign-1" }]);
  await expect(run(model, (ctx) => use.ride(ctx, "sign-1", { on: "door-2", stays: true }))).rejects.toThrow(/goes along with something or it stays/);
});
