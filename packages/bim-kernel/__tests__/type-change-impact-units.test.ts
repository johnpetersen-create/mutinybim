/**
 * @jest-environment node
 *
 * previewTypeChangeImpact (idea #35) says what unit each number is in, and
 * compares connector numbers unrounded: a change smaller than any rounding is
 * still reported.
 */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, exampleFloorDrain, previewTypeChangeImpact, type ModelState } from "../src";

const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

function drains(): ModelState {
  let m: ModelState = { modelId: "type-change-units", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "place_part", partId: "fd1", typeId: "test.fd", partType: exampleFloorDrain(), levelId: "L1", discipline: "plumbing", position: { x: 10 * FT, y: 10 * FT }, mark: "FD-1" });
  m = run(m, { type: "place_part", partId: "fd2", typeId: "test.fd", levelId: "L1", discipline: "plumbing", position: { x: 20 * FT, y: 10 * FT }, mark: "FD-2" });
  return m;
}

describe("previewTypeChangeImpact: units and unrounded numbers", () => {
  const m = drains();
  const type = m.elements["test.fd"];
  const outlet = type?.kind === "part_type" ? Number(type.definition.typeValues.outlet_diameter) : NaN;

  it("gives each number its quantity and the unit it is stored in", () => {
    const impact = previewTypeChangeImpact(m, { typeId: "test.fd", values: { outlet_diameter: 4 * 25.4 } });
    expect(impact.changed.map((p) => p.mark)).toEqual(["FD-1", "FD-2"]);
    expect(impact.changed[0]?.changes).toEqual([
      { name: "outlet_diameter", label: "Outlet size", kind: "length", unit: "mm", before: outlet, after: 4 * 25.4 },
      { name: "connector:outlet.diameter", label: "Outlet diameter", kind: "length", unit: "mm", before: outlet, after: 4 * 25.4 },
    ]);
  });

  it("reports a connector change inside one rounding step", () => {
    const after = outlet + 0.0004;
    const impact = previewTypeChangeImpact(m, { typeId: "test.fd", values: { outlet_diameter: after } });
    const connector = impact.changed[0]?.changes.find((c) => c.name === "connector:outlet.diameter");
    expect(connector).toEqual({ name: "connector:outlet.diameter", label: "Outlet diameter", kind: "length", unit: "mm", before: outlet, after });
  });
});

describe("type impact refuses incomplete results", () => {
  const typeId = "test.fd";
  const m = drains();
  const type = m.elements[typeId];
  if (type?.kind !== "part_type") throw new Error("missing test type");
  const def = type.definition;
  const withDefinition = (definition: typeof def) => ({ ...m, elements: { ...m.elements, [typeId]: { ...type, definition } } });

  it("cannot clear a required value without a default, just like set_parameters", () => {
    const model = withDefinition({ ...def, typeParams: def.typeParams.map(p => p.name === "outlet_diameter" ? { ...p, required: true } : p) });
    const values = { outlet_diameter: null };
    expect(() => run(model, { type: "set_parameters", id: typeId, scope: "type", values })).toThrow(/Outlet size needs a value/);
    expect(() => previewTypeChangeImpact(model, { typeId, values })).toThrow(/Outlet size needs a value/);
  });

  it("keeps a valid default when clearing a required override", () => {
    const model = withDefinition({ ...def, typeParams: def.typeParams.map(p => p.name === "outlet_diameter" ? { ...p, required: true, default: 100 } : p) });
    const result = previewTypeChangeImpact(model, { typeId, values: { outlet_diameter: null } });
    expect(result.changed.map(row => row.changes.map(c => c.after))).toEqual([[100, 100], [100, 100]]);
  });

  it("does not silently drop connector changes when another connector formula fails", () => {
    const outlet = def.connectors[0];
    if (!outlet) throw new Error("missing outlet");
    const model = withDefinition({
      ...def,
      typeParams: [...def.typeParams, { name: "ratio", kind: "number", label: "Ratio", default: 1 }],
      connectors: [...def.connectors, { ...outlet, id: "secondary", diameter: { formula: "100 / ratio" } }],
    });
    const preview = (ratio: number) => previewTypeChangeImpact(model, { typeId, values: { outlet_diameter: 100, ratio } });
    expect(preview(2).changed[0]?.changes.map(c => c.name)).toContain("connector:outlet.diameter");
    expect(() => preview(0)).toThrow(/division by zero/i);
  });
});
