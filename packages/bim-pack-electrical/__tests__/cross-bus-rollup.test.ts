/**
 * @jest-environment node
 *
 * A main switchboard MC-1 feeds its sections MS-1 and MS-2 through bus links
 * (an integral cross-bus). The sections have several bus connectors
 * (bus_left, bus_in, bus_right), none named as the input, so the kernel stores
 * each bus link as a branch onto one section. The bus links are distribution,
 * not branch loads: each carries its section's loads up to MC-1, a section
 * reads MC-1 as its supply, and a genuinely unknown load says what is missing.
 */
import type { ModelState, ParamDef, PartConnector, PartTypeDefinition } from "@permitzip/bim-kernel";
import { serviceLinkName } from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ELECTRICAL_SCRIPT_READS, ElectricalLoadEngine, electricalCheck } from "@permitzip/bim-pack-electrical";
import { ELECTRICAL_ELEMENT_ROW_FACTS } from "../src/planned-row-facts";
import { Building, distributionType } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const text = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });
const num = (name: string, label: string, unit: ParamDef["unit"]): ParamDef => ({ name, label, kind: "number", unit, min: 0 });
const bus = (id: string): PartConnector => ({ id, label: id, domain: "electrical", systemKind: "power", position: [0, 0, 300], direction: [0, 0, 1], shape: "none", voltage: { param: "voltage" }, poles: 3 });

/** A switchboard section joined to the next by its bus: three bus connectors, none of them "the" input. */
const SECTION: PartTypeDefinition = {
  ...distributionType("Switchboard", "Section 1200A 208Y/120V", 208, "3", 42, 1200, "MLO"),
  typeParams: [num("voltage", "Voltage", "v"), { name: "phases", label: "Phases", kind: "choice", choices: ["1", "3"] }, num("circuits", "Circuits", "count"), num("bus_rating", "Bus", "a"), text("mains", "Mains")],
  instanceParams: [text("panel_name", "Panel name")],
  connectors: [bus("bus_left"), bus("bus_in"), bus("bus_right")],
};
const MAIN = distributionType("Switchboard", "Main 1200A 208Y/120V", 208, "3", 42, 1200, "1200A MCB");

const loadsRead = ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.loads")!;
const facts = (model: ModelState, elementId: string) => (ELECTRICAL_ELEMENT_ROW_FACTS.run(model, { elementId }) as { facts: Record<string, string | number | boolean> } | null)?.facts;

/** MC-1 → MS-1 (on bus_in) and MS-2 (on bus_left); MS-1 carries 2,845 VA; MS-2 one 1,000 VA load. */
function crossBus(): Building {
  const b = new Building();
  b.ok({ type: "place_part", partId: "mc1", typeId: "type-main", partType: MAIN, levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "", values: { panel_name: "MC-1" } });
  b.ok({ type: "place_part", partId: "ms1", typeId: "type-section", partType: SECTION, levelId: "lvl-1", position: { x: 1200, y: 0 }, mark: "", values: { panel_name: "MS-1" } });
  b.ok({ type: "place_part", partId: "ms2", typeId: "type-section", levelId: "lvl-1", position: { x: 2400, y: 0 }, mark: "", values: { panel_name: "MS-2" } });
  b.ok({ type: "create_service_link", linkId: "x-ms1", sourceId: "mc1", members: [{ elementId: "ms1", connector: "bus_in" }], electrical: { feederType: "bus", ratingA: 1200 } });
  b.ok({ type: "create_service_link", linkId: "x-ms2", sourceId: "mc1", members: [{ elementId: "ms2", connector: "bus_left" }], electrical: { feederType: "bus", ratingA: 1200 } });
  b.place("wh1", "equip2", { voltage: 208, load_va: 2_000 }, "WH-1");
  b.place("r1", "receptacle", { voltage: 120, load_va: 845 }, "R-1");
  b.ok({ type: "create_service_link", linkId: "c-wh1", sourceId: "ms1", positions: [1, 3], members: [{ elementId: "wh1" }] });
  b.ok({ type: "create_service_link", linkId: "c-r1", sourceId: "ms1", positions: [5], members: [{ elementId: "r1" }] });
  b.place("eq2", "receptacle", { voltage: 120, load_va: 1_000 }, "EQ-2");
  b.ok({ type: "create_service_link", linkId: "c-eq2", sourceId: "ms2", positions: [1], members: [{ elementId: "eq2" }] });
  return b;
}

describe("bus links pass a switchboard section's loads up (cross-bus)", () => {
  it("stores the bus links as branches (no named input), the case the engine must still roll up", () => {
    const b = crossBus();
    const link = b.el("x-ms1");
    expect(link.kind === "service_link" && link.role).toBe("branch");
  });

  it("MC-1 carries MS-1 and MS-2, and each bus link reads its section's load, not 'unknown'", () => {
    const b = crossBus();
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    expect(engine.report(b.head, "ms1")?.connectedVa).toBeCloseTo(2_845, 6);
    const mc1 = engine.report(b.head, "mc1");
    expect(mc1?.connectedVa).toBeCloseTo(3_845, 6);
    const x1 = mc1?.links.find((l) => l.linkId === "x-ms1");
    expect(x1).toMatchObject({ feeds: "ms1", members: [] });
    expect(x1?.incomplete).toBeUndefined();
    expect(facts(b.head, "x-ms1")).toMatchObject({ connected_load_complete: true, connected_load_va: 2_845 });
  });

  it("a section reads MC-1 as its supply, and electrical.loads on MC-1 is complete", () => {
    const b = crossBus();
    const ms1 = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(b.head, "ms1");
    expect(ms1?.supplyFrom).toMatchObject({ sourceId: "mc1", sourceName: "MC-1" });
    const out = loadsRead.run(b.head, { panel: "MC-1" }) as { connectedVa: number; incomplete?: boolean };
    expect(out.connectedVa).toBeCloseTo(3_845, 6);
    expect(out.incomplete).toBeUndefined();
  });

  it("a genuinely unknown load below a section names what is missing, at the circuit and at the bus link", () => {
    const b = crossBus();
    b.place("eq3", "receptacle", { voltage: 120 }, "EQ-3");
    b.ok({ type: "create_service_link", linkId: "c-eq3", sourceId: "ms2", positions: [3], members: [{ elementId: "eq3" }] });
    expect(facts(b.head, "c-eq3")?.connected_load).toBe("unknown (missing load data: EQ-3 on MS-2-3 has no VA, watts, MCA or connection type load)");
    expect(facts(b.head, "x-ms2")?.connected_load).toMatch(/^unknown \(missing load data: EQ-3 on MS-2-3/);
    const out = loadsRead.run(b.head, { panel: "MC-1" }) as { incomplete?: boolean; capacity: { limitA: number | null } };
    expect(out.incomplete).toBe(true);
    expect(out.capacity.limitA).toBeNull();
  });

  it("the design check sees MC-1's load through the bus links", () => {
    const b = crossBus();
    const items = electricalCheck(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b.head);
    expect(items.some((i) => /MS-1|MS-2/.test(i.message) && /no load|not fed|nothing feeds/i.test(i.message))).toBe(false);
  });
});

describe("upstream capacity stays in line amps and within the source's limit", () => {
  it("a 2-pole 208 V panel on a 3-phase 1200 A bus cannot carry more than the bus's spare plus its own load", () => {
    const b = crossBus();
    const single = distributionType("Panelboard", "100A 208V 1PH", 208, "1", 24, 2_500, "MLO", { voltage_system: "120/208 1PH 3W" });
    b.ok({ type: "place_part", partId: "u1", typeId: "type-unit", partType: single, levelId: "lvl-1", position: { x: 3600, y: 0 }, mark: "", values: { panel_name: "U-1" } });
    b.ok({ type: "create_service_link", linkId: "f-u1", sourceId: "ms1", positions: [7, 9], members: [{ elementId: "u1" }] });
    b.place("rng", "equip2", { voltage: 208, load_va: 1_500 }, "RNG-1");
    b.ok({ type: "create_service_link", linkId: "c-rng", sourceId: "u1", positions: [1, 3], members: [{ elementId: "rng" }] });
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const u1 = engine.report(b.head, "u1")!;
    const up = u1.capacity.limits.find((l) => l.kind === "upstream")!;
    const ms1 = engine.report(b.head, "ms1")!;
    const spare = ms1.capacity.limitA! - ms1.sizingA!;
    // Its own amps plus the bus's spare amps: never the VA-equivalent 1.73 x spare of a 3-phase bus.
    const limit = ms1.capacity.limitA!;
    expect(limit).toBeLessThanOrEqual(1_200);
    expect(up.amps).toBeLessThanOrEqual(limit + 1e-9);
    expect(up.amps).toBeCloseTo(spare + u1.sizingA!, 6);
    expect(up.description).toBe(`what is left in MS-1 (${Math.round(spare)} A spare of ${Math.round(limit)} A)`);
  });
});

describe("a link from a section that is not a source names it by its panel name", () => {
  it("prints MS-2-1, not the part id, when the section's voltage is unreadable", () => {
    const b = crossBus();
    const type = b.el("type-section");
    if (type.kind !== "part_type") throw new Error("no section type");
    // A section whose type lost its voltage: no longer readable as distribution equipment.
    const broken = { ...type, definition: { ...type.definition, typeValues: { ...type.definition.typeValues, voltage: "" as unknown as number } } };
    const elements = { ...b.head.elements, [type.id]: broken };
    const link = b.el("c-eq2");
    if (link.kind !== "service_link") throw new Error("no circuit");
    expect(serviceLinkName(elements, link)).toBe("MS-2-1");
  });
});
