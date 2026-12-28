/** @jest-environment node */
/**
 * A panel that models the wires it hangs on. Its 6 in. top zone starts at the housing when the wires are marked
 * `support: true`: framing at the wire tops is no finding, and a duct 2 in. above the housing is one.
 *
 * Fails on the previous code: the zone started at the wire tops, so it reported the framing and missed the duct.
 */
import { withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { lintEdit } from "../src";
import { config, engineFor, FT, IN, Model, rulesFired, SUPPLY } from "./fixtures";

const BASE = 9 * FT;
const HOUSING = 3 * IN;
const WIRE = 10 * FT;

function panel(support: boolean, clearance: object = {}): PartTypeDefinition {
  const mark = support ? { support: true as const } : {};
  return {
    familyName: "Hung panel", typeName: "24 x 48", category: "mechanical_equipment", typeParams: [], typeValues: {},
    instanceParams: [{ name: "wire", label: "Wire height", kind: "length", unit: "mm", default: 4 * FT, min: 0 }],
    geometry: [
      { kind: "box", center: [0, 0, HOUSING / 2], size: [48 * IN, 24 * IN, HOUSING] },
      ...[-22, 22].flatMap((x) => [-10, 10].map((y) => ({
        kind: "cylinder" as const, axis: "z" as const, center: [x * IN, y * IN, { param: "wire", scale: 0.5, add: HOUSING }] as [number, number, { param: string; scale: number; add: number }],
        radius: 0.125 * IN, height: { param: "wire" }, ...mark,
      }))),
    ],
    symbol: [{ kind: "rect", center: [0, 0], size: [48 * IN, 24 * IN] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1" },
    connectors: [],
    clearances: [{ id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: 6 * IN, ...clearance }],
  };
}

function hung(def: PartTypeDefinition, wire = WIRE): Model {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "cp-1", typeId: "t", partType: def, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: BASE, mark: "CP-1", values: { wire } }));
  return m;
}

/** A purlin over the panel, its underside at the wire tops. */
const purlin = (m: Model, wire = WIRE) => withUpgradePolicy(() => true, () => m.ok({
  type: "create_element", elementId: "purlin", kind: "beam", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: -4 * FT }, end: { x: 0, y: 4 * FT } },
  size: { widthMm: 2.5 * IN, depthMm: 8 * IN }, baseOffsetMm: BASE + HOUSING + wire + 8 * IN,
}));
/** A 12 x 10 duct over the panel, its underside `gap` inches above the housing. */
const duct = (m: Model, gap: number) => m.duct("duct", SUPPLY, [[-5, 0], [5, 0]], (BASE + HOUSING + (gap + 5) * IN) / FT, { shape: "rect", width: 12 * IN, height: 10 * IN });
const intrusions = (m: Model) => rulesFired(m.head).get("clearance-intrusion") ?? [];

it.each([4 * FT, WIRE])("leaves framing at the tops of %f mm wires alone", (wire) => {
  const m = hung(panel(true), wire);
  purlin(m, wire);
  expect(intrusions(m)).toEqual([]);
});

it("reports a duct 2 in. above the housing, and not one past the zone", () => {
  const close = hung(panel(true));
  purlin(close);
  duct(close, 2);
  expect(intrusions(close)).toEqual([expect.stringMatching(/duct is 0'-3 1\/2" into CP-1's wiring space \(0'-6" top\)/)]);
  const far = hung(panel(true));
  duct(far, 6);
  expect(intrusions(far)).toEqual([]);
});

it("reports the duct in the check of the edit that adds it, from the engine's reach index", () => {
  const m = hung(panel(true));
  const engine = engineFor(m.head);
  const before = m.head;
  const changedIds = duct(m, 2);
  const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: Number.POSITIVE_INFINITY });
  expect(block.new.filter((f) => f.rule === "clearance-intrusion")).toHaveLength(1);
});

it("measures a part with no marked supports from its whole body, as before", () => {
  const m = hung(panel(false));
  purlin(m);
  duct(m, 2);
  expect(intrusions(m)).toEqual([expect.stringMatching(/purlin is 0'-2 1\/2" into CP-1's wiring space/)]);
});

it("ends a zone that reaches the structure at the framing, starting from the housing", () => {
  const m = hung(panel(true, { toStructure: true }));
  purlin(m);
  expect(intrusions(m)).toEqual([]);
  duct(m, 2);
  expect(intrusions(m)).toHaveLength(1);
});
