/**
 * @jest-environment node
 *
 * #2263: the asset register reads an electrical system from served-from
 * links. A panel, transformer or switchboard has no joined run: its system is
 * the supply chain above it, read up its served-from links to a source nothing
 * feeds. A device on a circuit gets it too, beside any joined-run systems. A
 * link the model doesn't hold, or that doesn't list the part back, is
 * reported and gives nothing; a chain that stops early says so and why.
 */
import {
  ASSET_FEED_CHAIN_MAX,
  SERVICE_POINT,
  serviceById,
  DEFAULT_SETTINGS,
  assetRegister,
  assetRegisterScheduleDefinition,
  type BimElement,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import { NETWORK_ADAPTER_POINT } from "../src/connections/adapter-point";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { openScheduleWithFallback } from "../src/schedules/engine";

const typeOf = (familyName: string, category: PartTypeDefinition["category"]): PartTypeDefinition => ({
  familyName,
  typeName: "Test",
  category,
  typeParams: [],
  typeValues: { manufacturer: "Example", model_number: "X-1" },
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const part = (id: string, mark: string, typeId: string, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "part", typeId, levelId: "L1", position: { x: 1000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark, values: {}, ...extra });
const link = (id: string, sourceId: string, members: readonly [string, string][], extra: Record<string, unknown> = {}) =>
  el({ id, kind: "service_link", trade: "electrical", role: "feeder", source: { elementId: sourceId, port: "bus", positions: [] }, members: members.map(([elementId, connector]) => ({ elementId, connector })), description: "", ...extra });

/**
 * SWBD feeds T-1 from slots 2,4,6; T-1 feeds LP-1; LP-1 feeds a receptacle on
 * circuit 1 and a water heater on 3,5 (the heater is also on a hot water run).
 */
function model(extra: BimElement[] = [], patch: Record<string, Record<string, unknown>> = {}): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "t.swbd", kind: "part_type", definition: typeOf("Switchboard", "electrical_equipment") }),
    el({ id: "t.xfmr", kind: "part_type", definition: typeOf("Transformer", "electrical_equipment") }),
    el({ id: "t.panel", kind: "part_type", definition: typeOf("Panel", "electrical_equipment") }),
    el({ id: "t.rec", kind: "part_type", definition: typeOf("Receptacle", "electrical_device") }),
    el({ id: "t.wh", kind: "part_type", definition: typeOf("Water heater", "plumbing_fixture") }),
    el({ id: "sys-dhw", kind: "mep_system", name: "Domestic hot water", systemKind: "domestic_hot_water", domain: "pipe" }),
    el({ id: "run-hw", kind: "run_segment", systemId: "sys-dhw", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }),
    part("swbd", "SWBD", "t.swbd", { feeds: ["f-t1"] }),
    part("t-1", "T-1", "t.xfmr", { served: { primary: "f-t1" }, feeds: ["f-lp1"] }),
    part("lp-1", "LP-1", "t.panel", { served: { feeder: "f-lp1" }, feeds: ["c-1", "c-wh"] }),
    part("rec-1", "R-1", "t.rec", { served: { power: "c-1" } }),
    part("wh-1", "WH-1", "t.wh", { served: { power: "c-wh" }, links: { hw: { elementId: "run-hw", port: "start" } } }),
    link("f-t1", "swbd", [["t-1", "primary"]], { source: { elementId: "swbd", port: "bus", positions: [6, 2, 4] } }),
    link("f-lp1", "t-1", [["lp-1", "feeder"]], { source: { elementId: "t-1", port: "secondary", positions: [] } }),
    link("c-1", "lp-1", [["rec-1", "power"]], { role: "branch", source: { elementId: "lp-1", port: "bus", positions: [1] } }),
    link("c-wh", "lp-1", [["wh-1", "power"]], { role: "branch", source: { elementId: "lp-1", port: "bus", positions: [3, 5] } }),
    ...extra,
  ];
  const out = Object.fromEntries(els.map((e) => [e.id, e]));
  for (const [id, fields] of Object.entries(patch)) out[id] = { ...out[id], ...fields } as BimElement;
  return out;
}

const row = (elements: Record<string, BimElement>, id: string) => {
  const r = assetRegister(elements).rows.find((x) => x.elementId === id);
  if (!r) throw new Error(`no row ${id}`);
  return r;
};
const problems = (elements: Record<string, BimElement>, id: string) => assetRegister(elements).problems.filter((p) => p.elementId === id).map((p) => p.message);

describe("asset register: electrical systems from served-from links (#2263)", () => {
  it("reads a panel's feeder chain up to the source nothing feeds", () => {
    const lp = row(model(), "lp-1");
    expect(lp.system).toEqual({
      basis: "inferred",
      from: "the served-from circuit and feeders that power it",
      value: [{
        id: "f-lp1", name: "Power: SWBD-2,4,6 > T-1 to LP-1", connectors: ["feeder"], via: "served_from", complete: true,
        chain: [
          { linkId: "f-lp1", link: "T-1 to LP-1", role: "feeder", sourceId: "t-1", source: "T-1" },
          { linkId: "f-t1", link: "SWBD-2,4,6", role: "feeder", sourceId: "swbd", source: "SWBD" },
        ],
      }],
    });
    expect(lp.missing).not.toContain("system");
    expect(row(model(), "t-1").system.value?.map((s) => s.name)).toEqual(["Power: SWBD-2,4,6"]);
  });

  it("leaves the source nothing feeds missing, and says so, instead of guessing a utility", () => {
    const reg = assetRegister(model());
    expect(reg.rows.find((r) => r.elementId === "swbd")?.system).toEqual({ value: null, basis: "missing" });
    expect(reg.missing.system).toBe(1);
    expect(reg.summary).toContain("1 of 5 assets (20 %) have no system.");
    expect(reg.problems).toEqual([]);
  });

  it("reads a device's circuit, keeps joined-run systems beside it, and sorts them by name", () => {
    const rec = row(model(), "rec-1");
    expect(rec.system.value).toEqual([expect.objectContaining({ id: "c-1", name: "Power: SWBD-2,4,6 > T-1 to LP-1 > LP-1-1", via: "served_from", complete: true })]);
    const wh = row(model(), "wh-1");
    expect(wh.system).toMatchObject({
      basis: "inferred",
      from: "the runs joined to its connectors; the served-from circuit and feeders that power it",
      value: [
        { id: "sys-dhw", name: "Domestic hot water", connectors: ["hw"], via: "run" },
        { id: "c-wh", name: "Power: SWBD-2,4,6 > T-1 to LP-1 > LP-1-3,5", connectors: ["power"], via: "served_from" },
      ],
    });
    expect(wh.system.value?.[0]).not.toHaveProperty("chain");
  });

  it("joins two connectors served by the same link into one system", () => {
    const m = model([], {
      "wh-1": { served: { power: "c-wh", power_b: "c-wh" } },
      "c-wh": { ...model()["c-wh"], members: [{ elementId: "wh-1", connector: "power" }, { elementId: "wh-1", connector: "power_b" }] },
    });
    const power = row(m, "wh-1").system.value?.filter((s) => s.via === "served_from");
    expect(power).toEqual([expect.objectContaining({ id: "c-wh", connectors: ["power", "power_b"] })]);
  });

  it("reports a link the model doesn't hold, or an element that isn't a link, and reads nothing from it", () => {
    const gone = model([], { "rec-1": { served: { power: "c-gone" } } });
    expect(row(gone, "rec-1").system).toEqual({ value: null, basis: "missing", problem: "connector power is served from c-gone, which isn't in the model, so no system is read from it" });
    expect(problems(gone, "rec-1")).toEqual(["R-1: connector power is served from c-gone, which isn't in the model, so no system is read from it"]);
    const wrong = model([], { "rec-1": { served: { power: "L1" } } });
    expect(problems(wrong, "rec-1")).toEqual(["R-1: connector power is served from L1, which is a level, not a service link, so no system is read from it"]);
    const blank = model([], { "rec-1": { served: { power: "" } } });
    expect(problems(blank, "rec-1")).toEqual(["R-1: connector power is served from a blank link id, which isn't in the model, so no system is read from it"]);
  });

  it("reports a link that doesn't list the part back, and reads nothing from it", () => {
    const m = model([], { "c-1": { ...model()["c-1"], members: [{ elementId: "rec-1", connector: "other" }] } });
    expect(row(m, "rec-1").system.basis).toBe("missing");
    expect(problems(m, "rec-1")).toEqual(["R-1: connector power names LP-1-1 (c-1), but that link doesn't list it, so no system is read from it"]);
  });

  it("reports a missing link or source even when its id names an inherited property", () => {
    const missingLink = model([], { "rec-1": { served: { power: "constructor" } } });
    expect(row(missingLink, "rec-1").system.basis).toBe("missing");
    expect(problems(missingLink, "rec-1").join(" ")).toContain("constructor, which isn't in the model");
    const missingSource = model([], { "f-t1": { source: { elementId: "constructor", port: "bus", positions: [6, 2, 4] } } });
    expect(row(missingSource, "lp-1").system.value).toEqual([expect.objectContaining({ complete: false })]);
    expect(problems(missingSource, "lp-1").join(" ")).toContain("constructor, isn't in the model");
  });

  it("keeps the steps it read when the chain stops at a source that is gone, and says the chain isn't complete", () => {
    const m = model();
    delete m["swbd"];
    const lp = row(m, "lp-1");
    expect(lp.system.value).toEqual([expect.objectContaining({ name: "Power: swbd-2,4,6 > T-1 to LP-1", complete: false })]);
    expect(lp.system.problem).toBe("the source of swbd-2,4,6 (f-t1), swbd, isn't in the model, so the chain above it can't be read");
    expect(problems(m, "lp-1")).toEqual(["LP-1: the source of swbd-2,4,6 (f-t1), swbd, isn't in the model, so the chain above it can't be read"]);
  });

  it("stops at a source whose own feed can't be read, and says the chain isn't complete", () => {
    const m = model([], { "t-1": { served: { primary: "f-gone" } } });
    const lp = row(m, "lp-1");
    expect(lp.system.value).toEqual([expect.objectContaining({ name: "Power: T-1 to LP-1", complete: false })]);
    expect(problems(m, "lp-1")).toEqual(["LP-1: T-1: connector primary is served from f-gone, which isn't in the model, so no system is read from it"]);
    // T-1's own row reports it too.
    expect(problems(m, "t-1")).toEqual(["T-1: connector primary is served from f-gone, which isn't in the model, so no system is read from it"]);
  });

  it("stops a chain that loops and says so", () => {
    const m = model([link("f-back", "t-1", [["swbd", "line"]])], { swbd: { served: { line: "f-back" }, feeds: ["f-t1"] } });
    const lp = row(m, "lp-1");
    expect(lp.system.value).toEqual([expect.objectContaining({ complete: false })]);
    expect(problems(m, "lp-1")).toEqual(["LP-1: the supply chain loops back to T-1 at T-1 to SWBD, so it stops there"]);
  });

  it("keeps both supply names in the diagnostic without inventing a unique upstream path", () => {
    const m = model([part("gen", "GEN", "t.swbd", { feeds: ["f-alt"] }), link("f-alt", "gen", [["t-1", "alt"]])], { "t-1": { served: { primary: "f-t1", alt: "f-alt" }, feeds: ["f-lp1"] } });
    const lp = row(m, "lp-1");
    expect(lp.system.value?.[0]).toMatchObject({ name: "Power: T-1 to LP-1", complete: false });
    expect(problems(m, "lp-1")).toEqual(["LP-1: T-1 is fed by more than one link (GEN to T-1, SWBD-2,4,6), so the chain stops there"]);
  });

  it("stops a chain longer than the limit and says so", () => {
    const n = ASSET_FEED_CHAIN_MAX + 3;
    const chain: BimElement[] = [];
    for (let i = 0; i < n; i++) {
      chain.push(part(`p${i}`, `P${i}`, "t.panel", { ...(i > 0 ? { served: { feeder: `k${i}` } } : {}), feeds: [`k${i + 1}`] }));
      if (i > 0) chain.push(link(`k${i}`, `p${i - 1}`, [[`p${i}`, "feeder"]]));
    }
    const last = row(model(chain), `p${n - 1}`);
    const power = last.system.value?.[0];
    expect(power?.chain).toHaveLength(ASSET_FEED_CHAIN_MAX);
    expect(power?.complete).toBe(false);
    expect(problems(model(chain), `p${n - 1}`)).toEqual([`P${n - 1}: the supply chain is longer than ${ASSET_FEED_CHAIN_MAX} links, so it stops at P${n - 1 - ASSET_FEED_CHAIN_MAX}`]);
    // A chain exactly at the limit reaches its top.
    expect(row(model(chain), `p${ASSET_FEED_CHAIN_MAX}`).system.value?.[0]).toMatchObject({ complete: true });
  });

  it("reads only power links: a fire alarm loop or a plumbing link is no electrical system and no problem", () => {
    const m = model([
      part("facp", "FACP", "t.panel", { feeds: ["slc"] }),
      link("slc", "facp", [["rec-1", "in"]], { trade: "mechanical", adapter: "fire_alarm", role: "branch" }),
      link("pl-1", "wh-1", [["rec-1", "water"]], { trade: "plumbing", role: "branch" }),
    ], { "rec-1": { served: { in: "slc", water: "pl-1" } } });
    expect(row(m, "rec-1").system).toEqual({ value: null, basis: "missing" });
    expect(problems(m, "rec-1")).toEqual([]);
  });

  it("an add-on can trace another supply without changing the same model in other pack scopes", () => {
    const base = serviceById("domestic_cold_water");
    if (!base) throw new Error("Missing reference service");
    const adapter = "zzasset.utility";
    const service = { ...base, id: "zzasset.water", adapter, label: "Utility" };
    const assetSupply = { serviceId: service.id, basis: "the utility supply links" };
    const addOn = definePack({ id: "zzasset", name: "Test supply", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(SERVICE_POINT, [service]),
      contribute(NETWORK_ADAPTER_POINT, [{ id: adapter, assetSupply }]),
    ]);
    const m = model([], { "f-lp1": { adapter } });
    expect(row(m, "lp-1").system.basis).toBe("missing");
    withPackSet(PackSet.create([addOn]), () => {
      expect(row(m, "lp-1").system).toMatchObject({
        from: assetSupply.basis, value: [{ name: "Utility: T-1 to LP-1", complete: true }],
      });
    });
    expect(row(m, "lp-1").system.basis).toBe("missing");
  });

  it("a broken parallel supply cannot silently select the one remaining feed", () => {
    const m = model([], { "t-1": { served: { primary: "f-t1", alt: "gone" } } });
    expect(row(m, "lp-1").system.value?.[0]).toMatchObject({ name: "Power: T-1 to LP-1", complete: false });
    expect(problems(m, "lp-1").join(" ")).toContain("gone");
  });

  it("names a source with no mark by its id", () => {
    const m = model([], { "t-1": { mark: "  " } });
    expect(row(m, "lp-1").system.value?.[0]?.name).toBe("Power: SWBD-2,4,6 > t-1 to LP-1");
  });
});

describe("asset register schedule: the power system prints live (#2263)", () => {
  const state = (elements: Record<string, BimElement>) => ({ elements, connections: [], modelId: "assets", revision: 1 as Revision, settings: DEFAULT_SETTINGS });
  const systemColumn = (elements: Record<string, BimElement>) => {
    const grid = openScheduleWithFallback(state(elements), assetRegisterScheduleDefinition({ categories: ["electrical_equipment"] }), { viewId: "v", revision: 1 as Revision }).rows();
    const col = grid.values.get("system");
    const values = col?.type === "text" ? [...col.values] : [];
    return Object.fromEntries(grid.elementIds.map((id, i) => [id, values[i]]));
  };

  it("prints the chain, MISSING at the top source, and follows a slot move", () => {
    expect(systemColumn(model())).toEqual({ swbd: "MISSING", "t-1": "Power: SWBD-2,4,6", "lp-1": "Power: SWBD-2,4,6 > T-1 to LP-1" });
    const moved = model([], { "f-t1": { ...model()["f-t1"], source: { elementId: "swbd", port: "bus", positions: [8, 10, 12] } } });
    expect(systemColumn(moved)).toMatchObject({ "lp-1": "Power: SWBD-8,10,12 > T-1 to LP-1" });
  });

  it("invalidates only exact upstream reads after a move, source rename, and link change", () => {
    const extra = Array.from({ length: 100 }, (_, n) => part(`extra${n}`, `P-${n}`, "t.panel"));
    const definition = assetRegisterScheduleDefinition({ categories: ["electrical_equipment"] });
    const session = openScheduleWithFallback(state(model(extra)), definition, { viewId: "v", revision: 1 as Revision });
    expect(session.reads?.().kinds).toEqual(expect.arrayContaining(["service_link", "part"]));
    const touched = new Set<string>();
    const apply = (revision: number, id: string, elements: Record<string, BimElement>) => {
      touched.clear();
      const observed = { ...elements };
      for (const { id } of extra) {
        const current = elements[id];
        if (current?.kind !== "part") throw new Error("Missing test panel");
        observed[id] = { ...current, get mark() { touched.add(id); return current.mark; } };
      }
      session.apply({ model: state(observed), revision, changedIds: [id] });
      const grid = session.rows();
      const col = grid.values.get("system");
      return col?.type === "text" ? col.values[grid.elementIds.indexOf("lp-1")] : null;
    };
    const moved = model(extra, { extra5: { position: { x: 4000, y: 2000 } } });
    apply(2, "extra5", moved);
    expect([...touched]).toEqual(["extra5"]);
    const renamed = { ...moved, swbd: part("swbd", "MAIN", "t.swbd", { feeds: ["f-t1"] }) };
    expect(apply(3, "swbd", renamed)).toBe("Power: MAIN-2,4,6 > T-1 to LP-1");
    expect(touched.size).toBe(0);
    const feeder = link("f-t1", "swbd", [["t-1", "primary"]]);
    expect(apply(4, "f-t1", { ...renamed, "f-t1": feeder })).toBe("Power: MAIN to T-1 > T-1 to LP-1");
    expect(touched.size).toBe(0);
  });

  it("recomputes the gaps total when a feeder disappears, then repairs the same rows", () => {
    const session = openScheduleWithFallback(state(model()), assetRegisterScheduleDefinition({ categories: ["electrical_equipment"] }), { viewId: "v", revision: 1 as Revision });
    const original = session.rows().totals?.get("missing_count")?.value;
    if (original === undefined) throw new Error("Missing register total");
    const elements = model();
    delete elements["f-t1"];
    const remove = session.apply({ model: state(elements), revision: 2, changedIds: [], removedIds: ["f-t1"] });
    expect(remove.upserts.map((row) => row.rowKey).sort()).toEqual(["lp-1", "t-1"]);
    expect(remove.totals?.missing_count?.value).toBe(original + 1);
    const restore = session.apply({ model: state(model()), revision: 3, changedIds: ["f-t1"] });
    expect(restore.totals?.missing_count?.value).toBe(original);
  });

  it("readmits a filtered-out asset when its missing upstream link appears", () => {
    const definition = assetRegisterScheduleDefinition({ categories: ["electrical_equipment"] });
    const elements = model();
    delete elements["f-t1"];
    const session = openScheduleWithFallback(state(elements), {
      ...definition, filters: [...definition.filters, { path: "asset_system", op: "equals", value: "Power: SWBD-2,4,6 > T-1 to LP-1" }],
    }, { viewId: "v", revision: 1 as Revision });
    expect(session.rows().elementIds).toEqual([]);
    session.apply({ model: state(model()), revision: 2, changedIds: ["f-t1"] });
    expect(session.rows().elementIds).toEqual(["lp-1"]);
    session.apply({ model: state(model([], { swbd: { mark: "MAIN" } })), revision: 3, changedIds: ["swbd"] });
    expect(session.rows().elementIds).toEqual([]);
    session.apply({ model: state(model()), revision: 4, changedIds: ["swbd"] });
    expect(session.rows().elementIds).toEqual(["lp-1"]);
  });
});
