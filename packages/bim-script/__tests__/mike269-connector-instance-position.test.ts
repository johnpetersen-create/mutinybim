/**
 * @jest-environment node
 *
 * Idea #269: "connector positions that vary per instance, so one diffuser
 * type serves every layout". The first step is to find out whether part types
 * already allow it, and to write the answer where a script author looks.
 *
 * They do: a connector position is a dimension, and a dimension can name an
 * instance parameter. Each placed copy then puts its connector where its own
 * value says, and routes start there. This test pins that behaviour, and the
 * reference now answers the question an author asks.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, partConnector, withUpgradePolicy, partTypeIssues, resolveConnectors, type Command, type ModelState, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { parts, searchReference, units } from "../src";

/** A plenum box whose outlet slides along its front by an instance value, `outlet_offset` (mm). */
function plenum() {
  const b = parts.part("Plenum box", { type: "600", category: "air_terminal" });
  b.box({ length: units.mm(600), width: units.mm(600), height: units.mm(300) });
  b.instanceParam("outlet_offset", { label: "Outlet offset", kind: "number", unit: "mm", default: 0, min: -200, max: 200 });
  b.connectorAt({ id: "outlet", label: "Outlet", domain: "duct", systemKind: "supply_air", shape: "round", diameter: units.mm(200), at: [units.mm(300), { param: "outlet_offset" }, units.mm(150)], facing: "front" });
  return b.build();
}

function commit(model: ModelState, command: Command): ModelState {
  // Every peer reads every feature (a part made by a script is gated on it).
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

describe("idea #269: a connector position can follow an instance parameter", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("the type is valid and each value moves the connector", () => {
    const def = plenum();
    expect(partTypeIssues(def)).toEqual([]);
    expect(resolveConnectors(def, {})[0]?.position).toEqual([300, 0, 150]);
    expect(resolveConnectors(def, { outlet_offset: 150 })[0]?.position).toEqual([300, 150, 150]);
    expect(resolveConnectors(def, { outlet_offset: -120 })[0]?.position).toEqual([300, -120, 150]);
  });

  it("two placed copies of one type put their outlets where their own values say", () => {
    const empty: ModelState = { modelId: "mike269", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    let m = commit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "save_part_types", types: [{ typeId: "demo.plenum", definition: plenum() }] });
    m = commit(m, { type: "place_part", partId: "a", typeId: "demo.plenum", levelId: "L1", position: { x: 0, y: 0 }, values: { outlet_offset: 0 } });
    m = commit(m, { type: "place_part", partId: "b", typeId: "demo.plenum", levelId: "L1", position: { x: 0, y: 0 }, values: { outlet_offset: 150 } });
    const type = m.elements["demo.plenum"] as PartTypeElement;
    const at = (id: string) => partConnector(m.elements[id] as PartInstance, type, "outlet")?.position;
    expect(at("a")?.y).toBeCloseTo(0, 6);
    expect(at("b")?.y).toBeCloseTo(150, 6);
    expect(at("a")?.x).toBeCloseTo(at("b")?.x ?? NaN, 6);
  });

  it.each(["connector position instance parameter", "connector position that varies per instance", "move a connector per placed copy"])(
    'the reference answers "%s"',
    (query) => {
      const hit = searchReference(query).find((h) => h.name === "PartBuilder.connectorAt");
      expect(hit).toBeDefined();
      expect(hit && "summary" in hit ? hit.summary : "").toMatch(/instance parameter/);
    },
  );
});
