/**
 * @jest-environment node
 *
 * One house through every stage, and what a change to it does. The example
 * changes a window, a girder truss and the rafter spacing at its end; its own
 * reports are read against the model it leaves.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, elementsOfKind, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, GRAPH_DETERMINATIONS_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { fasteningOf, gravityTransferOf, gravityTransferSets, houseSetsOf, lumberOrders, readWoodPurchase, roofFramingOf, wallFramingOf, woodFabricationOf, woodFabrications, woodHouseStatus, woodPanelSets, woodPurchaseOf, woodPurchases, woodPurchaseValues, woodTakeoffOf, type WoodPurchaseInput } from "@permitzip/bim-pack-structural";
import { runScript, sliceModel } from "@permitzip/bim-script";
import example from "../../bim-script/examples/residential-whole-house";

installFirstPartyAddOns();
const FEATURES = [GRAPH_DETERMINATIONS_FEATURE, ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
interface After { readonly footings: readonly string[]; readonly packDesigns: string; readonly toBuy: { readonly panels: readonly string[] }; readonly toCut: { readonly stale: boolean; readonly pieces: number }; readonly house: readonly string[] }
let house: ModelState;
let report: Readonly<Record<string, unknown>>;
beforeAll(async () => {
  const empty: ModelState = { modelId: "whole-house", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const output = await withUpgradePolicy(() => true, () => runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:whole-house" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 800));
  house = withUpgradePolicy(() => true, () => output.batches.reduce((cur, cmd) => {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
    return { ...res.model, revision: (cur.revision + 1) as Revision };
  }, empty));
  report = Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value]));
}, 120_000);
const stages = (rows: readonly string[]) => Object.fromEntries(rows.map((r) => [r.split(":")[0], r.split(": ")[1]?.split(".")[0]]));
const before = () => report["8. The house"] as readonly string[];
const after = () => report["9. After the change"] as After;

it("carries every pound of dead load to a footing", () => {
  expect(report["3. Gravity"]).toMatchObject({ complete: true, residual: 0 });
  const p = gravityTransferOf(house.elements, gravityTransferSets(house.elements)[0]!)!;
  expect(p.result.equilibrium.applied.dead).toBeGreaterThan(0);
  expect(Math.abs(p.result.equilibrium.residual.dead)).toBeLessThan(1);
});

it("never says a stage passes when part of it is open", () => {
  const got = stages(before());
  expect(before()[0]).toBe("framing: 23 of 23 sets pass");
  expect(got).toMatchObject({ member_design: "incomplete", gravity: "review_required", lateral: "incomplete", connections: "incomplete", anchors: "not_started", concealed_spaces: "pass", services: "pass", lumber: "review_required", panels: "incomplete", purchase: "incomplete", fabrication: "incomplete" });
  // The house and wing floors pass 1,000 sq ft together: that is answered, not missed.
  expect(report["5b. Fire blocking"]).toMatchObject({ complete: true, open: expect.arrayContaining([expect.stringMatching(/^noted: Floor framings .*stand side by side, 1161 sq ft together/)]) });
  // Each one that isn't a pass gives its reason.
  for (const row of before().slice(1)) if (!row.endsWith("pass")) expect(row).toMatch(/^[a-z_]+: [a-z_]+\. ./);
});

it("moves the pipes clear only by the way that was picked", () => {
  const cuts = (label: string) => (report[label] as readonly string[]).filter((t) => t.startsWith("prohibited_cut"));
  expect(cuts("6a. Services through the framing").length).toBeGreaterThan(0);
  expect(cuts("6c. After the first way, which a person would pick")).toEqual([]);
});

it("marks the saved designs, the connectors and the issued pieces out of date when the house changes", () => {
  expect(report["3c. Pack designs"]).toMatchObject({ records: "7 saved, 0 out of date" });
  expect(after().packDesigns).toBe("7 saved, 7 out of date");
  expect(stages(after().house)).toMatchObject({ member_design: "stale", connections: "stale", fabrication: "stale" });
  expect(after().toCut).toMatchObject({ stale: true });
  expect(report["7b. To cut"]).toMatchObject({ stale: false });
});

it("counts again what the change needs", () => {
  const bought = (r: unknown, what: string) => Number((r as After["toBuy"]).panels.find((p) => p.includes(what))?.split("buy ")[1]);
  // The wider window takes sheathing off the wall.
  expect(bought(after().toBuy, "wall panel")).toBeLessThan(bought(report["7a. To buy"], "wall panel"));
  expect(after().toCut.pieces).toBeLessThan((report["7b. To cut"] as After["toCut"]).pieces);
});

it("agrees with the model it leaves", () => {
  const status = woodHouseStatus(house.elements, houseSetsOf(house.elements, lumberOrders(house.elements)[0]!), "imperial");
  const row = (stage: string) => status.rows.filter((r) => r.stage === stage).map((r) => r.state);
  expect(row("fabrication")).toContain("stale");
  expect(row("connections")).toContain("stale");
  expect(woodFabricationOf(house.elements, woodFabrications(house.elements)[0]!)?.stale).toBe(true);
  expect(elementsOfKind(house.elements, "level")).toHaveLength(2);
});

describe("one scope and one count", () => {
  const list = () => woodPurchases(house.elements)[0]!;
  const stated = () => readWoodPurchase(list()).settings!;
  const withList = (elements: ModelState["elements"], patch: Partial<WoodPurchaseInput>, id: string = list().id): ModelState["elements"] => {
    const made = woodPurchaseValues({ ...stated(), ...patch });
    if ("refused" in made) throw new Error(made.refused);
    const el = list() as BimElement & { readonly values?: object };
    return { ...elements, [id]: { ...el, id, values: { ...el.values, ...made.values } } as BimElement };
  };
  const copy = (el: BimElement, id: string): ModelState["elements"] => ({ ...house.elements, [id]: { ...el, id } as BimElement });
  const roofs = () => stated().framing.filter((id) => roofFramingOf(house.elements, house.elements[id]!) !== null);
  /** The garage's walls and trusses, by where they stand: 10 ft clear of the house. */
  const garage = () => {
    const trusses = roofs().find((id) => roofFramingOf(house.elements, house.elements[id]!)!.trusses.length > 0)!;
    const walls = new Set(roofFramingOf(house.elements, house.elements[trusses]!)!.trusses.flatMap((t) => t.bearings.flatMap((b) => b.on ?? [])));
    const at = (id: string) => { const w = house.elements[id]; return w?.kind === "wall" ? Math.min(w.start.x, w.end.x) : -Infinity; };
    const west = Math.min(...[...walls].map(at)) - 1;
    return stated().framing.filter((id) => id === trusses || at(wallFramingOf(house.elements, house.elements[id]!)?.wallId ?? "") >= west);
  };

  it("nails a rafter to its plate where it bears, and not where a hanger holds it", () => {
    const id = roofs().find((x) => roofFramingOf(house.elements, house.elements[x]!)!.system === "rafters")!;
    const rafters = roofFramingOf(house.elements, house.elements[id]!)!.members.filter((m) => m.role === "rafter");
    const row = (per: "seat" | "end") => fasteningOf(house.elements, { framing: [id], fastening: [{ id: per, joint: per, roles: ["rafter"], fastener: "SAMPLE nail", per, count: 3, source: "SAMPLE" }] }).counts[0]!;
    // Every rafter runs from the wall plate up to the ridge beam or a valley.
    expect(rafters.length).toBeGreaterThan(30);
    const seated = rafters.reduce((n, m) => n + (m.bearingMm ?? []).filter((b) => b > 0).length, 0);
    expect(row("seat")).toMatchObject({ places: seated, count: 3 * seated });
    expect(row("end").places).toBe(seated);
    expect(seated).toBeLessThan(2 * rafters.length);
  });

  it("splits one order, layout and connector set between two lists, with nothing in both", () => {
    const away = garage();
    expect(away.length).toBeGreaterThan(3);
    const near = stated().framing.filter((id) => !away.includes(id));
    const elements = withList(withList(house.elements, { framing: near }), { framing: away }, "garage-list");
    const all = woodPurchaseOf(house.elements, list())!, [a, b] = [list().id, "garage-list"].map((id) => woodPurchaseOf(elements, elements[id]!)!) as [typeof all, typeof all];
    const measured = (r: typeof all, group: string) => r.lines.filter((l) => l.group === group).reduce((n, l) => n + l.measured.quantity, 0);
    for (const group of ["panels", "fasteners", "connectors", "trusses"]) {
      expect(measured(all, group)).toBeGreaterThan(0);
      expect([group, Math.round(measured(a, group) + measured(b, group))]).toEqual([group, Math.round(measured(all, group))]);
    }
    // Lumber is measured as the sticks bought, and two cutting plans can't share an offcut: a few more, never twice.
    const [split, whole] = [measured(a, "lumber") + measured(b, "lumber"), measured(all, "lumber")];
    expect(split).toBeGreaterThanOrEqual(whole);
    expect(split).toBeLessThan(1.01 * whole);
    expect(measured(b, "trusses")).toBe(measured(all, "trusses"));
    expect(a.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["order-shared", "panels-shared"]));
    expect(a.findings.map((f) => f.code)).not.toContain("bought-twice");
  });

  it("counts the framing once when a second panel layout or purchase list repeats it", () => {
    const framing = stated().framing;
    const once = woodTakeoffOf(house.elements, framing);
    const counts = (t: typeof once) => t.lines.filter((l) => l.group === "panels" || l.group === "fasteners").map((l) => [l.item, l.quantity]);
    const layout = woodPanelSets(house.elements)[0]!;
    for (const [again, why] of [[copy(layout, "zz-layout"), /lays panels an earlier layout already lays/], [copy(list(), "zz-list"), /another purchase list already does/]] as const) {
      const twice = woodTakeoffOf(again, framing);
      expect(counts(twice)).toEqual(counts(once));
      expect(twice.missing.some((m) => why.test(m.why))).toBe(true);
    }
    const both = withList(copy(layout, "zz-layout"), { panels: [layout.id, "zz-layout"] });
    const bought = (elements: ModelState["elements"]) => woodPurchaseOf(elements, elements[list().id]!)!;
    expect(bought(both).lines.map((l) => [l.key, l.buy])).toEqual(bought(house.elements).lines.map((l) => [l.key, l.buy]));
    expect(bought(both).findings.map((f) => f.code)).toContain("panels-twice");
  });

  it("combines complementary fastening rows on the same framing and does not let an empty list claim them", () => {
    const rows = stated().fastening!;
    expect(rows.length).toBeGreaterThan(1);
    const counts = (elements: ModelState["elements"]) => woodTakeoffOf(elements, stated().framing).lines
      .filter((l) => l.group === "fasteners").map((l) => [l.item, l.quantity]);
    const split = withList(withList(house.elements, { fastening: rows.slice(0, 1) }), { fastening: rows.slice(1) }, "zz-supplement");
    expect(counts(split)).toEqual(counts(house.elements));
    expect(counts(withList(house.elements, { fastening: [] }, "00-empty"))).toEqual(counts(house.elements));
  });

  it("keeps a role missing when its only schedule entry excludes that set", () => {
    const framing = stated().framing;
    const row = { id: "stud", roles: ["stud"], joint: "base", fastener: "nail", per: "end" as const, count: 1, source: "sample" };
    const count = (sets?: string[]) => fasteningOf(house.elements, { framing, fastening: [{ ...row, sets }] }).unstated.find((r) => r.role === "stud")?.members ?? 0;
    expect(count()).toBe(0);
    expect(count(["a different wall"])).toBeGreaterThan(0);
  });

  it("tells a truss of another span or ply apart, in either unit system", () => {
    const keys = (units: "imperial" | "metric") => woodPurchaseOf(house.elements, list(), units)!.lines.filter((l) => l.group === "trusses").map((l) => l.key);
    expect(keys("imperial")).toEqual(keys("metric"));
    expect(keys("imperial").length).toBeGreaterThan(1);
    for (const k of keys("imperial")) expect(k).toMatch(/^truss\/\[".+",7315,\d\]$/);
  });
});
