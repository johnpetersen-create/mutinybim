/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
//
// A view's Show only on a linked file: what it leaves out goes before the cut,
// so what stood behind it is drawn, in the cut itself and through the hosted
// plan cutter's real worker process.
import * as WebIFC from "web-ifc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, DISCIPLINE_POINT, SERVICE_POINT, asRevision, commandSchema, executeCommand, linkedLeftOutByShowOnly, linkedPlanDisplay, listDisciplines, modelLevels, showOnlyRequest, showOnlyTest, withUpgradePolicy, type ModelState, type ReferencePlan, type ServiceRow, type ViewElement } from "@permitzip/bim-kernel";
import { backgroundCutFor } from "@permitzip/bim-editor-contracts/building-model/view-background-request";
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { stepOwners } from "@permitzip/bim-ifc/linked/step-owners";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { IDENTITY4, cutIfcPlan, cutIfcSection } from "@permitzip/bim-sheets/ifc-plan";
import { IfcText } from "../../../packages/bim-ifc/__tests__/i9-fixtures";
import { hostedPlans, scriptPlans, type HostedPlans } from "../src/ifc-plan-backgrounds";
import { planRequest } from "../src/ifc-plan-input";

installFirstPartyAddOns();

const A = "architecture", S = "structure", P = "plumbing", M = "mechanical", F = "fire_protection";

/** A wall with a taller column behind it, a pipe under a duct, a sprinkler main, a railing, something unnamed, and a stair with a post of its own. */
function building(leaveOut: readonly string[] = []): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.storey("Level 2", 4000);
  const along = { axis: [0, 1, 0], z: [1, 0, 0] } as const;
  const has = (name: string) => !leaveOut.includes(name);
  const box = (x: number, y: number, h: number) => t.body([t.extrude(t.rect(x, y), h)]);
  if (has("wall")) t.wall("Level 1", "Wall", [0, 0], 6000, 200, 3000);
  if (has("column")) t.product("Level 1", "IFCCOLUMN", "Column", [3000, 1800, 0], box(300, 300, 3600), ".COLUMN.");
  if (has("duct")) t.product("Level 1", "IFCDUCTSEGMENT", "Duct", [1000, 1000, 900], box(1000, 200, 4000), ".RIGIDSEGMENT.", along);
  const pipe = t.product("Level 1", "IFCPIPESEGMENT", "Pipe", [-1000, 1000, 500], box(100, 100, 8000), ".RIGIDSEGMENT.", along);
  const main = t.product("Level 1", "IFCPIPESEGMENT", "Main", [-1000, 5000, 500], box(100, 100, 8000), ".RIGIDSEGMENT.", along);
  t.product("Level 1", "IFCRAILING", "Railing", [0, 7000, 0], box(2000, 50, 1000), ".HANDRAIL.");
  if (has("thing")) t.product("Level 1", "IFCBUILDINGELEMENTPROXY", "Thing", [4000, 7000, 0], box(500, 500, 1000), ".NOTDEFINED.");
  const stair = t.product("Level 1", "IFCSTAIR", "Stair", [0, 0, 0], null, ".STRAIGHT_RUN_STAIR.");
  const flight = t.product("Level 1", "IFCSTAIRFLIGHT", "Flight", [9000, 1000, 0], box(1000, 3000, 1000), "10,10,175.,280.,.STRAIGHT.");
  const post = t.product("Level 1", "IFCMEMBER", "Post", [9000, 4000, 0], box(200, 200, 1000), ".POST.");
  t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${stair},(#${flight},#${post})`);
  const inSystem = (name: string, kind: string, id: number) => t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${id}),$,#${t.system(name, kind)}`);
  inSystem("Cold 1", "DOMESTICCOLDWATER", pipe);
  inSystem("Sprinklers 1", "FIREPROTECTION", main);
  return t.text();
}

const TEXT = building();
let api: WebIFC.IfcAPI;
beforeAll(async () => { api = new WebIFC.IfcAPI(); await api.Init(); });

type Cut = "plan" | "section";
/** A cut of the file. `only`: what the view shows only, left out before the cut as the worker does it. */
function cutOf(kind: Cut, text: string, only?: readonly string[], showOnlyUnidentified = true): ReferencePlan {
  const bytes = new TextEncoder().encode(text), modelId = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
  try {
    const request = showOnlyRequest(only ? { showOnlyDisciplines: only, showOnlyUnidentified } : {}), leftOut = request && showOnlyTest(request), owner = stepOwners(api, modelId);
    const options = { id: "link", file: "link.ifc", bytes, discipline: A, ifcToHostMetres: IDENTITY4, ...(leftOut ? { leavesOut: (id: number, category: string) => leftOut(owner(id, category)) } : {}) } as const;
    return kind === "plan"
      ? cutIfcPlan(api, modelId, { ...options, storeyName: "Level 1", cutAboveLevelMm: 1200, display: linkedPlanDisplay() }).plan
      : cutIfcSection(api, modelId, { ...options, cut: { start: { x: -3000, y: -2000 }, end: { x: 9000, y: -2000 }, direction: 1, depthMm: 6000 } }).plan;
  } finally {
    api.CloseModel(modelId);
  }
}
const linesOf = (plan: ReferencePlan, category: string) => plan.layers.filter((l) => l.category === category).map((l) => [l.kind, l.segments]);
const classes = (plan: ReferencePlan) => [...new Set(plan.layers.map((l) => l.category))].sort();
const lengthOf = (plan: ReferencePlan, category: string) => Math.round(plan.layers.filter((l) => l.category === category).reduce((sum, { segments: s }) => sum + s.reduce((n, _v, i) => (i % 4 === 0 ? n + Math.hypot((s[i + 2] ?? 0) - (s[i] ?? 0), (s[i + 3] ?? 0) - (s[i + 1] ?? 0)) : n), 0), 0));

describe("a linked cut that shows some disciplines only", () => {
  it("draws the pipe a duct covered in plan, as if the duct weren't in the file", () => {
    const all = cutOf("plan", TEXT), only = cutOf("plan", TEXT, [P]);
    // Two pipes, each 8 m long and 0.1 m wide; the duct hides 4 m of one. Dropping its lines after the cut would leave the gap.
    expect(lengthOf(all, "IFCPIPESEGMENT")).toBeLessThan(2 * 16_200 - 7_000);
    expect(lengthOf(only, "IFCPIPESEGMENT")).toBe(16_200);
    expect(classes(only)).not.toContain("IFCDUCTSEGMENT");
    expect(linesOf(cutOf("plan", TEXT, [P, F]), "IFCPIPESEGMENT")).toEqual(linesOf(cutOf("plan", building(["duct"])), "IFCPIPESEGMENT"));
  });

  it("draws the column a wall covered in section, as if the wall weren't in the file", () => {
    const all = cutOf("section", TEXT), only = cutOf("section", TEXT, [S]);
    expect(classes(only)).not.toContain("IFCWALL");
    expect(lengthOf(only, "IFCCOLUMN")).toBeGreaterThan(lengthOf(all, "IFCCOLUMN") + 4_000);
    expect(linesOf(only, "IFCCOLUMN")).toEqual(linesOf(cutOf("section", building(["wall"])), "IFCCOLUMN"));
  });

  it("draws as if the objects of no known discipline weren't in the file, where the view hides them", () => {
    expect(classes(cutOf("plan", TEXT, [P]))).toContain("IFCBUILDINGELEMENTPROXY");
    expect(cutOf("plan", TEXT, [P], false).layers).toEqual(cutOf("plan", building(["thing"]), [P]).layers);
  });

  it("asks each part of an assembly for itself", () => {
    expect(classes(cutOf("plan", TEXT, [S]))).toEqual(expect.arrayContaining(["IFCMEMBER"]));
    expect(classes(cutOf("plan", TEXT, [S]))).not.toContain("IFCRAILING");
    expect(classes(cutOf("plan", TEXT, [P]))).not.toContain("IFCMEMBER");
  });

  it("goes by the systems of the file, and shows fire protection for any part of it", () => {
    const pipes = (...only: string[]) => lengthOf(cutOf("plan", TEXT, only), "IFCPIPESEGMENT");
    expect([pipes(P), pipes(F), pipes(M), pipes("fire_alarm"), pipes("fire_sprinkler"), pipes(P, "fire_alarm")]).toEqual([16_200, 16_200, 0, 16_200, 16_200, 32_400]);
  });

  it("is a drawing with nothing in it when the file has none of the chosen work", () => {
    const wallOnly = IfcText.start("mm");
    wallOnly.storey("Level 1", 0);
    wallOnly.wall("Level 1", "Wall", [0, 0], 6000, 200, 3000);
    const { layers, bounds } = cutOf("plan", wallOnly.text(), [P]);
    expect([layers, bounds]).toEqual([[], { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } }]);
  });

  it("changes nothing for Everything", () => {
    for (const kind of ["plan", "section"] as const) for (const only of [[], ["all"], [P, "all"]]) expect(cutOf(kind, TEXT, only)).toEqual(cutOf(kind, TEXT));
  });
});

/** An add-on's railings and its own system, and a firm's discipline that is part of plumbing. */
const RAILS = "zz.rails", BAR = "firm:bar";
const beer = { id: "zz.beer", label: "Beer", discipline: RAILS, medium: "liquid", regime: "pressure", connector: "pipe", quantities: [], asSystem: true, asLoad: false, ifc: { system: "IfcDistributionSystem", predefinedType: "USERDEFINED", objectType: "BEER" } } as unknown as ServiceRow;
const OWN = PackSet.create(
  [definePack({ id: "zz", name: "Rails", version: "1.0.0", kernel: "*" }, [contribute(DISCIPLINE_POINT, [{ id: RAILS, label: "Rails", display: { colour: "#112233" }, importedClasses: [{ entity: "IfcRailing" }], linkedServices: ["domestic_cold_water"] }]), contribute(SERVICE_POINT, [beer])])],
  { firm: [contribute(DISCIPLINE_POINT, [{ id: BAR, label: "Bar", parent: P, display: { colour: "#445566" } }])] },
);

describe("the request for a cut", () => {
  const asked = (...only: string[]) => showOnlyRequest({ showOnlyDisciplines: only });

  it.each(["zz.trades:rails", "zz." + "r".repeat(93)])("keeps the registered discipline %s in linked prints", (id) => {
    const set = PackSet.create([definePack({ id: "zz", name: "Rails", version: "1.0.0", kernel: "*" }, [
      contribute(DISCIPLINE_POINT, [{ id, label: "Rails", display: { colour: "#112233" }, importedClasses: [{ entity: "IfcRailing" }] }]),
    ])]);
    const props = { showOnlyDisciplines: [id] }, rail = { ifcClass: "IFCRAILING" };
    commandSchema.parse({ type: "set_view_properties", viewId: "v", props });
    const request = withPackSet(set, () => {
      expect(linkedLeftOutByShowOnly(props, rail)).toBe(false);
      return asked(id);
    });
    const sent = planRequest.parse(JSON.parse(JSON.stringify({ kind: "plan", level: "L1", cutHeightMm: 1200, showOnly: request }))).showOnly;
    if (!sent) throw new Error("no request");
    expect(showOnlyTest(sent)(rail)).toBe(false);
    expect(showOnlyTest(sent)({ ifcClass: "IFCWALL" })).toBe(true);
  });

  it("carries what the model adds, so that another process reads the file as the model does", () => {
    const railing = { ifcClass: "IFCRAILING" }, pipe = { ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Beer 1", objectType: "BEER" }] };
    const request = withPackSet(OWN, () => asked(RAILS));
    if (!request) throw new Error("no request");
    const sent = planRequest.parse(JSON.parse(JSON.stringify({ kind: "plan", level: "L1", cutHeightMm: 1200, showOnly: request }))).showOnly;
    expect(sent).toEqual(request);
    const test = showOnlyTest(sent ?? request);
    expect([test(railing), test(pipe), test({ ifcClass: "IFCWALL" }), test({ ifcClass: "IFCGIZMO" })]).toEqual([false, false, true, false]);
    // Without them the worker would take the railing for the architect's alone.
    expect(showOnlyTest({ disciplines: [RAILS] })(railing)).toBe(true);
    // And a system of plumbing's that it also looks for.
    expect(["Domestic Cold Water 1", "Vent 1"].map((name) => test({ ifcClass: "IFCPIPESEGMENT", systems: [{ name }] }))).toEqual([false, true]);
    const bar = withPackSet(OWN, () => asked(BAR));
    expect(bar && showOnlyTest(bar)({ ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Cold", predefinedType: "DOMESTICCOLDWATER" }] })).toBe(false);
  });

  it("leaves out the same as 3D does, which reads the model's own rows directly", () => {
    // Both of an add-on's: one whose pieces often come with no system named, and one whose system is only wiring.
    const signs = { ...beer, id: "zz.signs", label: "Signs", medium: "signal", ifc: { ...beer.ifc, objectType: "SIGNS" } } as unknown as ServiceRow;
    const set = PackSet.create([definePack({ id: "zz", name: "Rails", version: "1.0.0", kernel: "*" }, [
      contribute(DISCIPLINE_POINT, [{ id: RAILS, label: "Rails", display: { colour: "#112233" }, importedClasses: [{ entity: "IfcRailing" }, { entity: "IfcPipeSegment", unknownSystem: true }], linkedServices: ["domestic_cold_water"] }]),
      contribute(SERVICE_POINT, [beer, signs]),
    ])]);
    const objects = [
      { ifcClass: "IFCPIPESEGMENT" }, { ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Cold 1", predefinedType: "DOMESTICCOLDWATER" }] }, { ifcClass: "IFCRAILING" }, { ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Domestic Cold Water 1" }] },
      ...["SIGNS", "BEER"].flatMap((objectType) => ["IFCVALVE", "IFCPIPESEGMENT", "IFCCABLESEGMENT"].map((ifcClass) => ({ ifcClass, systems: [{ name: "One", objectType }] }))),
      { ifcClass: "IFCWALL" }, { ifcClass: "IFCBUILDINGELEMENTPROXY" },
    ];
    for (const only of [RAILS, P, M, F, A]) for (const showOnlyUnidentified of [true, false]) withPackSet(set, () => {
      const props = { showOnlyDisciplines: [only], showOnlyUnidentified }, request = showOnlyRequest(props);
      const sent = planRequest.parse(JSON.parse(JSON.stringify({ kind: "plan", level: "L1", cutHeightMm: 1200, showOnly: request }))).showOnly;
      if (!sent) throw new Error("no request");
      expect([only, objects.map(showOnlyTest(sent))]).toEqual([only, objects.map((el) => linkedLeftOutByShowOnly(props, el))]);
    });
  });

  it("says when objects of no known discipline go too, and only then", () => {
    const both = (showOnlyUnidentified?: boolean, ...only: string[]) => showOnlyRequest({ showOnlyDisciplines: only, ...(showOnlyUnidentified === undefined ? {} : { showOnlyUnidentified }) });
    const off = both(false, P), thing = { ifcClass: "IFCBUILDINGELEMENTPROXY" };
    expect(off).toEqual({ disciplines: [P], unidentified: false });
    expect([both(true, P), both(undefined, P), both(false), both(false, "all")]).toEqual([{ disciplines: [P] }, { disciplines: [P] }, null, null]);
    const sent = planRequest.parse(JSON.parse(JSON.stringify({ kind: "plan", level: "L1", cutHeightMm: 1200, showOnly: off }))).showOnly;
    expect([sent, asked(P)].map((request) => request && showOnlyTest(request)(thing))).toEqual([true, false]);
  });

  it("is the same for the same choice, and absent for Everything", () => {
    expect(asked(P, A, P)).toEqual({ disciplines: [A, P] });
    expect([asked(), asked("all"), showOnlyRequest(undefined)]).toEqual([null, null, null]);
  });

  it("sends nothing every process has, and lets none of it be replaced", () => {
    expect(listDisciplines().some(({ id }) => id.includes("."))).toBe(true);
    expect(Object.keys(withPackSet(OWN, () => asked(P)) ?? {})).toEqual(["disciplines", "ownDisciplines", "ownSystems"]);
    expect(withPackSet(OWN, () => asked(P))?.ownDisciplines?.map(({ id }) => id)).toEqual([RAILS, BAR]);
    // Nor may a request that wasn't written here.
    const test = showOnlyTest({ disciplines: [M], ownDisciplines: [{ id: "mechanical.automation", parent: A }, { id: "mechanical.unheard_of", parent: A, importedClasses: [{ entity: "IfcWall" }] }] });
    expect([test({ ifcClass: "IFCDUCTSEGMENT" }), test({ ifcClass: "IFCWALL" })]).toEqual([false, true]);
  });

  it("takes no row that would redefine a built-in discipline, and nothing it doesn't know", () => {
    const parse = (showOnly: unknown) => planRequest.safeParse({ kind: "plan", level: "L1", cutHeightMm: 1200, showOnly }).success;
    expect(parse({ disciplines: [P] })).toBe(true);
    for (const id of ["core.trades", "firm.bad", "firm:bad.row", "zz..rails", "zz.bad-id", "zz." + "r".repeat(94)]) {
      expect(parse({ disciplines: [P], ownDisciplines: [{ id }] })).toBe(false);
    }
    const many = Array.from({ length: 500 }, (_, i) => ({ id: `zz.s${i}`, label: "x".repeat(200), discipline: P }));
    for (const bad of [{ disciplines: [P], ownSystems: many }, { disciplines: [] }, { disciplines: [P], ownDisciplines: [{ id: P }] }, { disciplines: [P], ownSystems: [{ id: "domestic_cold_water", label: "x", discipline: A }] }, { disciplines: [P], more: 1 }, [P]]) expect(parse(bad)).toBe(false);
  });
});

describe("the hosted plan cutter", () => {
  const allow = async () => true;
  const bytes = new TextEncoder().encode(TEXT);
  const ref: IfcReference = { id: "link", label: "link", currentVersionId: "v1", disciplines: [A], contributor: null, adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
    versions: [{ id: "v1", number: 1, bytes: bytes.byteLength, fragBytes: 2, fileId: "file", originalFileName: "link.ifc", createdAt: "now", suppliedBy: { name: "Test", organization: null } }] };
  const cutter = () => hostedPlans(async () => [ref], {
    find: async (model, id) => ({ id, model_id: model, name: "link.ifc", category: "ifc", audience: "all", size_bytes: bytes.byteLength, storage_backend_id: "memory", committed: true }),
    open: async (upload) => ({ body: new Blob([bytes]).stream(), info: { key: upload.id, sizeBytes: bytes.byteLength, modifiedAt: "2026-12-29T00:00:00.000Z" } }),
  }, () => null);

  const run = (m: ModelState, command: unknown): ModelState => {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command as Parameters<typeof executeCommand>[1]));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  };
  const views = (m: ModelState) => Object.values(m.elements).filter((el): el is ViewElement => el.kind === "view");
  const modelOf = (...choices: readonly (readonly string[])[]): ModelState => choices.reduce<ModelState>((m, showOnlyDisciplines, i) =>
    run(m, { type: "create_view", viewId: `v${i}`, name: `View ${i}`, viewType: "floor_plan", props: { level: "Level 1", ...(showOnlyDisciplines.length > 0 ? { showOnlyDisciplines } : {}) } }),
  { modelId: "own", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

  beforeAll(() => bindModelPacks("own", OWN));
  afterAll(() => unbindModelPacks("own"));

  it("leaves out what each view does, by the model's own add-ons, in its own process", async () => {
    const m = modelOf([], [P], [RAILS]);
    const drawn = await scriptPlans(m, views(m), cutter(), allow);
    const plans = ["v0", "v1", "v2"].map((id) => drawn[id]?.[0]?.plan);
    expect(plans.map((plan) => plan && [lengthOf(plan, "IFCPIPESEGMENT") > 0, classes(plan).includes("IFCRAILING"), classes(plan).includes("IFCWALL")])).toEqual([[true, true, true], [true, false, false], [false, true, false]]);
    expect(plans[1] && lengthOf(plans[1], "IFCPIPESEGMENT")).toBe(16_200);
  }, 120_000);

  const strict = (m: ModelState, viewId: string) => run(m, { type: "set_view_properties", viewId, props: { showOnlyUnidentified: false } });

  it("cuts anew for a view that hides objects of no known discipline, and leaves them out there", async () => {
    const m = strict(modelOf([P], [P]), "v1"), drawn = await scriptPlans(m, views(m), cutter(), allow);
    expect(["v0", "v1"].map((id) => drawn[id]?.[0]?.plan).map((plan) => plan && classes(plan))).toEqual([["IFCBUILDINGELEMENTPROXY", "IFCPIPESEGMENT"], ["IFCPIPESEGMENT"]]);
    // Where a view shows everything it is no other cut.
    const all = strict(modelOf([], []), "v1"), [one, two] = views(all), levels = modelLevels(all);
    expect(one && two && backgroundCutFor(two, levels)).toEqual(one && backgroundCutFor(one, levels));
  }, 120_000);

  it("cuts once for views that show the same, and says what to do past eight", async () => {
    let cuts = 0;
    const read: HostedPlans = async () => { cuts++; return { backgrounds: [], skipped: [] }; };
    const same = modelOf([P, A], [A, P], [P, A]);
    await scriptPlans(same, views(same), read, allow);
    expect(cuts).toBe(1);
    const levels = modelLevels(same), [view] = views(modelOf([])), [narrowed] = views(same);
    expect(view && Object.keys(backgroundCutFor(view, levels) ?? {})).not.toContain("showOnly");
    expect(narrowed && backgroundCutFor(narrowed, levels)?.showOnly?.disciplines).toEqual([A, P]);
    const nine = modelOf([], [A], [S], [P], [M], [F], [A, S], [P, M], [P, F]);
    await expect(scriptPlans(nine, views(nine), read, allow)).rejects.toThrow("These views need more than 8 different linked plans. Each different level, view range or Show only choice needs its own. Ask for fewer views at a time, or give views of the same level the same Show only.");
    expect(cuts).toBe(9);
  });
});
