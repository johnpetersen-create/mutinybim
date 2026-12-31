/**
 * @jest-environment node
 *
 * A leg with no recorded load must not read as spare capacity (#1215). One bus
 * feeds two legs: H1 and T1 with known loads, and transformer T9 with a
 * disconnect and panel P9 whose load was never recorded.
 */
import { builtinFormTemplate, evaluateFormSchedule } from "@permitzip/bim-kernel";
import { ELECTRICAL_SCRIPT_READS, ElectricalLoadEngine, necElectricalRules } from "../src";
import { ELECTRICAL_ELEMENT_ROW_FACTS } from "../src/planned-row-facts";
import { distributionType, referenceBuilding, type Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";

interface Loads {
  readonly incomplete?: true;
  readonly refused?: string;
  readonly connectedVa: number;
  readonly capacity: { readonly headroomA: number | null; readonly limitA: number | null; readonly incomplete?: true; readonly missing?: readonly { linkId: string; elementIds: readonly string[]; message: string }[]; readonly reason: string };
  readonly links: readonly { readonly linkId: string; readonly incomplete?: true }[];
  readonly estimates?: readonly unknown[];
}
interface Check {
  readonly items: readonly { readonly severity: string; readonly says: string; readonly elementIds: readonly string[] }[];
}

const read = <T>(b: Building, id: string, input: object) => ELECTRICAL_SCRIPT_READS.find((r) => r.id === id)!.run(b.head, { nec_edition: "2023", ...input }) as T;
const loads = (b: Building, panel: string) => read<Loads>(b, "electrical.loads", { panel });
const gapWarnings = (b: Building, input: object = {}) => read<Check>(b, "electrical.check", input).items.filter((i) => /no load to count|unknown, not zero/.test(i.says));

/** The reference building with a second leg: MDP feeds T9, which feeds disconnect DS. */
function mixedLegs(): Building {
  const b = referenceBuilding();
  b.place("t9", "transformer", { panel_name: "T9" });
  b.ok({
    type: "place_part",
    partId: "ds",
    typeId: "type-ds",
    partType: distributionType("Disconnect switch", "200A", 208, "3", 0, 200, "MLO"),
    levelId: "lvl-1",
    position: { x: 9000, y: 9000 },
    mark: "DS",
    values: { panel_name: "DS" },
  });
  b.ok({ type: "create_service_link", linkId: "f-t9", sourceId: "mdp", positions: [8, 10, 12], members: [{ elementId: "t9" }], electrical: { ratingA: 100 } });
  b.ok({ type: "create_service_link", linkId: "f-ds", sourceId: "t9", members: [{ elementId: "ds" }] });
  return b;
}

function withPanel(b: Building): void {
  b.place("p9", "panel208", { panel_name: "P9" });
  b.ok({ type: "create_service_link", linkId: "f-p9", sourceId: "ds", members: [{ elementId: "p9" }] });
}

describe("missing load evidence upstream of a feeder (#1215)", () => {
  it("names the gap at every board above it, keeps the known subtotal and withholds spare capacity", () => {
    const known = loads(referenceBuilding(), "mdp");
    expect(known.capacity.headroomA).toBeGreaterThan(0);
    const b = mixedLegs();
    withPanel(b);
    b.place("u", "receptacle", { voltage: 120 }, "U-1");
    b.ok({ type: "create_service_link", linkId: "c-u", sourceId: "p9", positions: [1], members: [{ elementId: "u" }] });

    const gap = { linkId: "c-u", elementIds: ["u"], message: "P9-1: U-1 has no load to count" };
    for (const panel of ["p9", "ds", "t9", "mdp"]) {
      const r = loads(b, panel);
      expect(r).toMatchObject({ incomplete: true, refused: expect.stringContaining("U-1 has no load to count") });
      expect(r.capacity).toMatchObject({ incomplete: true, limitA: null, headroomA: null, missing: [gap] });
    }
    expect(loads(b, "mdp").connectedVa).toBe(known.connectedVa);
    expect(loads(b, "mdp").links.filter((l) => l.incomplete).map((l) => l.linkId)).toEqual(["f-t9"]);

    // The sibling's own load is complete, but the room left on the shared bus isn't known.
    const sibling = loads(b, "h1");
    expect(sibling).not.toHaveProperty("refused");
    expect(sibling.capacity).toMatchObject({ headroomA: null, missing: [gap] });
    expect(sibling.capacity.reason).toContain("U-1 has no load to count");
  });

  it("keeps both missing loads when two panels have identical labels and device marks", () => {
    const b = mixedLegs();
    b.place("p9", "panel208", { panel_name: "L1" });
    b.ok({ type: "create_service_link", linkId: "f-p9", sourceId: "ds", members: [{ elementId: "p9" }] });
    for (const sourceId of ["l1", "p9"]) {
      const elementId = `u-${sourceId}`;
      b.place(elementId, "receptacle", { voltage: 120 }, "U-1");
      b.ok({ type: "create_service_link", linkId: `c-${sourceId}`, sourceId, positions: [31], members: [{ elementId }] });
    }
    for (const panel of ["mdp", "l1", "p9"]) {
      const gaps = loads(b, panel).capacity.missing ?? [];
      expect(gaps.map((m) => m.linkId).sort()).toEqual(["c-l1", "c-p9"]);
      expect(gaps[0]?.message).toBe(gaps[1]?.message);
    }
  });

  it("agrees with the row facts on the same feeders", () => {
    const b = mixedLegs();
    const complete = (id: string) => (ELECTRICAL_ELEMENT_ROW_FACTS.run(b.head, { elementId: id }) as { facts: { connected_load_complete: boolean } }).facts.connected_load_complete;
    for (const link of loads(b, "mdp").links) expect([link.linkId, complete(link.linkId)]).toEqual([link.linkId, !link.incomplete]);
    expect(complete("f-t9")).toBe(false);
  });

  it("the electrical check warns once, where the load is missing", () => {
    const b = mixedLegs();
    const warnings = () => gapWarnings(b);
    expect(warnings()).toEqual([{ severity: "warning", says: expect.stringContaining("DS has no circuits and no assigned load"), elementIds: ["ds", "f-ds"] }]);
    expect(gapWarnings(b, { panel: "T9" })).toHaveLength(1);
    expect(gapWarnings(b, { panel: "H1" })).toHaveLength(0);

    withPanel(b);
    expect(warnings()).toEqual([{ severity: "warning", says: expect.stringContaining("P9 has no circuits and no assigned load"), elementIds: ["p9", "f-p9"] }]);

    b.place("u", "receptacle", { voltage: 120 }, "U-1");
    b.ok({ type: "create_service_link", linkId: "c-u", sourceId: "p9", positions: [1], members: [{ elementId: "u" }] });
    expect(warnings()).toEqual([{ severity: "warning", says: expect.stringContaining("U-1 on P9-1 has no load to count"), elementIds: ["u"] }]);
  });

  it("a recorded zero, or the missing load itself, restores spare capacity", () => {
    const b = mixedLegs();
    withPanel(b);
    b.place("u", "receptacle", { voltage: 120 }, "U-1");
    b.ok({ type: "create_service_link", linkId: "c-u", sourceId: "p9", positions: [1], members: [{ elementId: "u" }] });
    const before = loads(b, "mdp").connectedVa;
    for (const va of [0, 1800]) {
      b.ok({ type: "set_parameters", id: "u", scope: "instance", values: { load_va: va } });
      for (const panel of ["mdp", "t9", "h1"]) {
        const r = loads(b, panel);
        expect(r).not.toHaveProperty("incomplete");
        expect(r.capacity).not.toHaveProperty("missing");
        expect(r.capacity.headroomA).toBeGreaterThan(0);
      }
      expect(loads(b, "mdp").connectedVa).toBe(before + va);
      expect(gapWarnings(b)).toHaveLength(0);
    }
  });

  it("an allowance on the empty panel counts, and stays listed as an allowance", () => {
    const b = mixedLegs();
    withPanel(b);
    b.ok({ type: "create_load", loads: [{ id: "allow", service: "power", servedBy: "p9", values: { va: 1200 } }] });
    const r = loads(b, "p9");
    expect(r).not.toHaveProperty("incomplete");
    expect(r).toMatchObject({ connectedVa: 1200, links: [], estimates: [expect.anything()] });
    expect(gapWarnings(b)).toHaveLength(0);
  });

  it("names a device outside the slice of the model that was read", () => {
    const b = referenceBuilding();
    const { ef1: _gone, ...elements } = b.head.elements;
    const report = new ElectricalLoadEngine(necElectricalRules("2023")).report({ elements }, "mdp");
    expect(report?.capacity.missing).toEqual([expect.objectContaining({ elementIds: ["ef1"], message: expect.stringContaining("isn't in this read of the model") })]);
  });

  it("follows a second device and later loads through the engine's cache", () => {
    const b = mixedLegs();
    withPanel(b);
    b.place("u", "receptacle", { voltage: 120 }, "U-1");
    b.ok({ type: "create_service_link", linkId: "c-u", sourceId: "p9", positions: [1], members: [{ elementId: "u" }] });
    const engine = new ElectricalLoadEngine(necElectricalRules("2023"));
    const missing = () => engine.report(b.head, "mdp")?.capacity.missing;
    expect(missing()).toHaveLength(1);
    b.place("v", "receptacle", { voltage: 120 }, "V-1");
    b.ok({ type: "add_link_members", linkId: "c-u", members: [{ elementId: "v" }] });
    expect(missing()).toEqual([{ linkId: "c-u", elementIds: ["u", "v"], message: "P9-1: U-1, V-1 have no load to count" }]);
    for (const id of ["u", "v"]) b.ok({ type: "set_parameters", id, scope: "instance", values: { load_va: 180 } });
    expect(missing()).toBeUndefined();
  });
});

it("shows recorded phase kVA on a partly known circuit without implying a complete load", () => {
  const b = referenceBuilding();
  const def = { kind: "panel" as const, elementId: "l1", rules: "nec-2023", template: builtinFormTemplate("panel") };
  const schedule = () => evaluateFormSchedule(b.head, def);
  b.place("known", "receptacle", { voltage: 120, load_va: 720 });
  b.place("unknown", "receptacle", { voltage: 120 });
  b.ok({ type: "create_service_link", linkId: "mixed", sourceId: "l1", positions: [17], members: [{ elementId: "unknown" }] });
  expect(schedule().grid.rows[8]).toContain("?");
  b.ok({ type: "add_link_members", linkId: "mixed", members: [{ elementId: "known" }] });
  const partial = schedule();
  expect(partial.grid.rows[8]).toContain("0.72+?");
  expect(partial.footer).toContain("INCOMPLETE LOADS");
  expect(partial.totals.map(t => t.label)).toContain("RECORDED LOAD ONLY");
  expect(partial.totals.map(t => t.label)).not.toContain("TOTAL DEMAND LOAD");
  expect(partial.summary).toBeNull();

  b.ok({ type: "set_parameters", id: "unknown", scope: "instance", values: { load_va: 0 } });
  const complete = schedule();
  expect(complete.grid.rows[8]).toContain("0.72");
  expect(complete.totals.filter(t => t.label.startsWith("PHASE "))).toEqual(partial.totals.filter(t => t.label.startsWith("PHASE ")));
  expect(complete.totals.map(t => t.label)).toContain("TOTAL DEMAND LOAD");
});

it("marks partial feeder totals in the chosen units and clears the warning once complete", () => {
  const b = referenceBuilding();
  const template = builtinFormTemplate("switchboard");
  if (template.body.layout !== "rows") throw new Error("Expected feeder rows");
  const columns = ["load", "load_va", "load_kva"].map(name => ({ heading: name, value: `{${name}}` }));
  const custom = { ...template, body: { ...template.body, columns } };
  const feeder = () => evaluateFormSchedule(b.head, { kind: "switchboard", elementId: "mdp", template: custom, rules: "nec-2023" });
  b.place("extra", "receptacle", { voltage: 120 });
  b.ok({ type: "create_service_link", linkId: "extra-leg", sourceId: "l1", positions: [17], members: [{ elementId: "extra" }] });
  expect(feeder().grid.rows[1]).toEqual(["12,240+?", "12,240+?", "12.24+?"]);
  expect(feeder().summary).toBeNull();
  expect(feeder().footer).toContain("INCOMPLETE LOADS");
  b.ok({ type: "set_parameters", id: "extra", scope: "instance", values: { load_va: 100 } });
  expect(feeder().grid.rows[1]).toEqual(["12,340", "12,340", "12.34"]);
  expect(feeder().footer).not.toContain("INCOMPLETE LOADS");
});
