/**
 * @jest-environment node
 *
 * Round 9 lane J9: connector integrity on the Checklist. The rules
 * report the kernel's findings as warnings (never an issue that blocks an
 * edit), from the full check and from an edit's scope, where an open end
 * finds the others through the lint grid. Fails on round 8b's code: the
 * rules don't exist.
 */
import { asElementId, type BimElement, type PartInstance } from "@permitzip/bim-kernel";
import { ALL_RULES, LintEngine } from "../src";
import { Model, config, rulesFired } from "./fixtures";
import { straightPiece, IN, type End } from "../../bim-kernel/__tests__/fixtures/j9-pieces";

const CONNECTOR_RULES = ["connector-touching-not-joined", "connector-shape-size-mismatch", "connector-end-type-mismatch", "connector-service-mismatch", "connector-misplaced"];

function piecesModel(a: End, b: End, at = 300): Model {
  const m = new Model();
  m.put({ id: asElementId("ta"), version: 1, authoredRev: {}, kind: "part_type", definition: straightPiece("A type", a) } as BimElement, { id: asElementId("tb"), version: 1, authoredRev: {}, kind: "part_type", definition: straightPiece("B type", b) } as BimElement);
  m.ok({ type: "place_part", partId: "A", typeId: "ta", levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "A" });
  m.ok({ type: "place_part", partId: "B", typeId: "tb", levelId: "lvl-1", position: { x: at, y: 0 }, offsetMm: 1000, mark: "B" });
  return m;
}

function joinPieces(m: Model): void {
  const a = m.head.elements.A as PartInstance;
  const b = m.head.elements.B as PartInstance;
  m.put({ ...a, links: { b: { elementId: asElementId("B"), port: "a" } } }, { ...b, links: { a: { elementId: asElementId("A"), port: "b" } } });
}

describe("j9 connector rules", () => {
  it("are warnings in the systems pack, so they show on the Checklist and never block", () => {
    const rules = ALL_RULES.filter((r) => CONNECTOR_RULES.includes(r.id));
    expect(rules.map((r) => [r.id, r.severity, r.pack, r.scope])).toEqual(CONNECTOR_RULES.map((id) => [id, "warning", "systems", "element"]));
  });

  it("touching but not joined fires in the full check, with the next step", () => {
    const fired = rulesFired(piecesModel({}, {}).head);
    expect(fired.get("connector-touching-not-joined")).toEqual(["A's out and B's in touch but aren't joined. Connect them (drag one end onto the other), or move one away"]);
    expect(rulesFired(piecesModel({}, {}, 320).head).get("connector-touching-not-joined")).toBeUndefined();
  });

  it("an edit's scope finds it through the grid: only the placed part is in scope", () => {
    const m = new Model();
    m.put({ id: asElementId("ta"), version: 1, authoredRev: {}, kind: "part_type", definition: straightPiece("A type") } as BimElement);
    m.ok({ type: "place_part", partId: "A", typeId: "ta", levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 1000, mark: "A" });
    const e = new LintEngine();
    e.build(m.head);
    const changed = m.ok({ type: "place_part", partId: "B", typeId: "ta", levelId: "lvl-1", position: { x: 300, y: 0 }, offsetMm: 1000, mark: "B" });
    e.advance(m.head, changed);
    const found = e.check({ config: config({ ruleset: "default" }), ids: ["B"] }).filter((f) => f.rule === "connector-touching-not-joined");
    expect(found.map((f) => [f.elementIds, f.severity])).toEqual([[["A", "B"], "warning"]]);
  });

  it("a joined pair reports end type, shape and service, each under its own rule", () => {
    const m = piecesModel({ endType: "mechanical.slip" }, { endType: "mechanical.flanged", shape: "rect", systemKind: "return_air", width: 12 * IN });
    joinPieces(m);
    const fired = rulesFired(m.head);
    expect(fired.get("connector-touching-not-joined")).toBeUndefined();
    expect(fired.get("connector-end-type-mismatch")?.[0]).toMatch(/^A's out has a slip end where it meets B's in, a flanged end; they join only with a slip-to-flange adapter/);
    expect(fired.get("connector-shape-size-mismatch")?.[0]).toMatch(/12 in round\) meets B's in \(12×10 in rectangular\)/);
    expect(fired.get("connector-service-mismatch")?.[0]).toMatch(/^A's out carries .* but is joined to B's in, which carries /);
  });

  describe("a connector off its part's body, at the size it is placed (#409)", () => {
    /** A 48 in. deep pit unless the placed part says otherwise; its inlet stays 36 in. down. */
    const sump = { ...straightPiece("Pit", { diameter: 4 * IN }), instanceParams: [{ name: "depth", label: "Depth", kind: "length" as const, default: 48 * IN }],
      geometry: [{ kind: "box" as const, center: [0, 0, { formula: "0 - depth / 2" }] as [number, number, { formula: string }], size: [300, 300, { param: "depth" }] as [number, number, { param: string }] }] };
    const pit = (depth: number) => {
      const m = new Model();
      const definition = { ...sump, connectors: sump.connectors.slice(0, 1).map((c) => ({ ...c, label: "Inlet", position: [-150, 0, -36 * IN] as [number, number, number] })) };
      m.put({ id: asElementId("tp"), version: 1, authoredRev: {}, kind: "part_type", definition } as BimElement);
      m.ok({ type: "place_part", partId: "P", typeId: "tp", levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, mark: "SP-1", values: { depth: depth * IN } });
      return m;
    };

    it("keeps cached connector distances in the current model units", () => {
      const model = pit(24).head;
      const message = (unitSystem: "imperial" | "metric") => rulesFired({ ...model, settings: { ...model.settings, unitSystem } }).get("connector-misplaced")?.[0];
      expect(message("imperial")).toContain("12 in outside");
      expect(message("metric")).toContain("305 mm outside");
      expect(message("imperial")).toContain("12 in outside");
    });

    it("names the part, the connector and how far off it is, joined or not", () => {
      expect(rulesFired(pit(48).head).get("connector-misplaced")).toBeUndefined();
      expect(rulesFired(pit(24).head).get("connector-misplaced")).toEqual(["SP-1's Inlet is 12 in outside the part's own body; put it on a face, or draw the stub it stands on"]);
    });

    it("is found again by the edit that makes the pit shallower, with the run that was joined to it", () => {
      const m = pit(48);
      m.ok({ type: "route_run", levelId: "lvl-1", domain: "duct", idPrefix: "r", size: { shape: "round", diameter: 4 * IN }, elevationMm: -36 * IN, system: { id: "s", kind: "supply_air", name: "SA" }, from: { kind: "part", partId: "P", connectorId: "a" }, points: [{ x: -150, y: 0 }, { x: -2000, y: 0 }] });
      m.put({ ...(m.head.elements.P as PartInstance), values: { depth: 24 * IN } });
      const e = new LintEngine();
      e.build(m.head);
      const found = e.check({ config: config({ ruleset: "default" }), ids: ["P"] }).filter((f) => f.rule === "connector-misplaced");
      expect(found.map((f) => [f.elementIds, f.severity])).toEqual([[["P", "r-s1"], "warning"]]);
      expect(found[0]?.message).toMatch(/^SP-1's Inlet is 12 in outside the part's own body; .* it stands on\. .* is joined there$/);
    });
  });

  it("a firm can turn one off", () => {
    const fired = rulesFired(piecesModel({}, {}).head, [], { disabled_rules: ["connector-touching-not-joined"] });
    expect(fired.get("connector-touching-not-joined")).toBeUndefined();
  });
});
