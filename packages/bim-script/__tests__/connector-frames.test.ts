/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, executeCommand, resolveConnectors, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, equipment, kitDeclarations, parts, runScript, sliceModel, units, type ConnectorAtSpec } from "../src";

beforeAll(() => installFirstPartyAddOns());

const supply: ConnectorAtSpec = {
  id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect",
  at: [units.mm(180), units.mm(240), units.mm(450)], facing: [3, 4, 0],
  width: units.mm(120), height: units.mm(80), flowDirection: "out", endType: "mechanical.flanged",
};
function make() {
  const b = parts.part("Test equipment", { type: "Synthetic", category: "mechanical_equipment" });
  b.cylinder({ diameter: units.mm(600), length: units.mm(900), axis: "z" });
  return b;
}

test("connectorAt constructs orthogonal frames for a radial opening and an explicitly rolled one", () => {
  const b = make();
  b.connectorAt(supply);
  b.connectorAt({ ...supply, id: "turned", widthAxis: [0, 0, 2] });
  b.connectorAt({ ...supply, id: "roof", facing: [0, 0, 2] });
  const [level, turned, roof] = b.build().connectors;
  expect(level).toMatchObject({ direction: [0.6, 0.8, 0], widthAxis: [-0.8, 0.6, 0], position: [180, 240, 450] });
  expect(turned).toMatchObject({ direction: [0.6, 0.8, 0], widthAxis: [0, 0, 1] });
  expect(roof).toMatchObject({ direction: [0, 0, 1], widthAxis: [0, 1, 0] });
});

test("face defaults remain compatible, width can be changed and connector metadata survives", () => {
  const b = make();
  const air = { id: "outside", label: "Outdoor air", domain: "duct", systemKind: "outside_air",
    shape: "rect", width: units.mm(120), height: units.mm(80), intake: "screen", values: { "demo.count": 2 } } as const;
  b.connector("bottom", air);
  b.connector("top", { ...air, id: "second", widthAxis: [1, 0, 0] });
  const [lower, upper] = b.build().connectors;
  expect(lower).toMatchObject({ direction: [0, 0, -1], widthAxis: [0, 1, 0], intake: "screen", values: { "demo.count": 2 } });
  expect(upper).toMatchObject({ direction: [0, 0, 1], widthAxis: [1, 0, 0] });
});

test("power keeps parameter bindings on both entry points, including a false continuous flag", () => {
  const b = make();
  const voltage = b.param("line_voltage", { label: "Voltage", value: 208 });
  const motorHp = b.param("motor_hp", { label: "Horsepower", value: 2 });
  const power = { id: "feed", label: "Motor", domain: "electrical", systemKind: "power", shape: "none",
    voltage, poles: 3, motorHp, loadClass: "motor", continuous: false } as const;
  b.connector("top", power);
  b.connectorAt({ ...power, id: "other", continuous: true, facing: "bottom", at: [units.mm(0), units.mm(0), units.mm(0)] });
  const def = b.build();
  expect(def.connectors[0]).toMatchObject({ voltage, motorHp, loadClass: "motor", continuous: false });
  const resolved = resolveConnectors({ ...def, typeValues: { ...def.typeValues, line_voltage: 480, motor_hp: 5 } });
  expect(resolved[1]).toMatchObject({ voltage: 480, motorHp: 5, poles: 3, loadClass: "motor", continuous: true });
});

test("invalid vectors are refused before adding a port", () => {
  const b = make();
  expect(() => b.connectorAt({ ...supply, facing: [0, 0, 0] })).toThrow(/nonzero/);
  expect(() => b.connectorAt({ ...supply, facing: [NaN, 0, 1] })).toThrow(/finite/);
  expect(() => b.connectorAt({ ...supply, widthAxis: [0, Infinity, 1] })).toThrow(/finite/);
  expect(() => b.connectorAt({ ...supply, widthAxis: [3, 4, 0] })).toThrow(/perpendicular/);
  expect(() => b.connectorAt({ ...supply, shape: "round", widthAxis: [0, 0, 1] })).toThrow(/rectangular/);
  expect(() => b.connectorAt({ ...supply, facing: "leftward" } as unknown as ConnectorAtSpec)).toThrow(/face/);
  expect(b.draft().connectors).toHaveLength(0);
});

test("the declarations shipped to kit users expose point frames and linked load data", () => {
  const types = kitDeclarations();
  expect(types).toContain("readonly facing: Face | readonly [number, number, number]");
  expect(types).toContain("readonly widthAxis?: readonly [number, number, number]");
  expect(types).toContain("readonly motorHp?: Dim");
});

describe("connectorAt on a 200 x 100 x 50 mm rectangular part (#2391)", () => {
  const mm = units.mm;
  const frontCenter = [mm(100), mm(0), mm(25)] as const;
  const basePort: Omit<ConnectorAtSpec, "id" | "label" | "facing"> = {
    domain: "duct",
    systemKind: "supply_air",
    shape: "rect",
    at: frontCenter,
    width: mm(40),
    height: mm(20),
    flowDirection: "out",
    endType: "mechanical.flanged",
  };

  function makeBoxPart() {
    const b = parts.part("Connector frame test box", { type: "200x100x50", category: "mechanical_equipment" });
    b.box({ length: mm(200), width: mm(100), height: mm(50) });
    return b;
  }

  test("preserves face-centre origin and supplied outward, inward, and tangent vectors without silent flipping", () => {
    const outward = makeBoxPart().connectorAt({ ...basePort, id: "outward", label: "Outward", facing: [5, 0, 0] });
    const inward = makeBoxPart().connectorAt({ ...basePort, id: "inward", label: "Inward", facing: [-1, 0, 0] });
    const tangentY = makeBoxPart().connectorAt({ ...basePort, id: "tangent_y", label: "Tangent Y", facing: [0, 1, 0] });
    const tangentZ = makeBoxPart().connectorAt({ ...basePort, id: "tangent_z", label: "Tangent Z", facing: [0, 0, 1] });
    const tangentPastCenter = makeBoxPart().connectorAt({
      ...basePort,
      id: "tangent_offset",
      label: "Tangent offset",
      at: [mm(100), mm(-10), mm(25)],
      facing: [0, 1, 0],
    });

    const outChecked = outward.check();
    const inChecked = inward.check();
    const tanYChecked = tangentY.check();
    const tanZChecked = tangentZ.check();
    const tanOffChecked = tangentPastCenter.check();

    const [outPort] = resolveConnectors(outChecked.definition);
    const [inPort] = resolveConnectors(inChecked.definition);
    const [tanYPort] = resolveConnectors(tanYChecked.definition);
    const [tanZPort] = resolveConnectors(tanZChecked.definition);

    // Origin stays fixed at the +x front face centre for all three directions.
    expect(outPort?.position).toEqual([100, 0, 25]);
    expect(inPort?.position).toEqual([100, 0, 25]);
    expect(tanYPort?.position).toEqual([100, 0, 25]);
    expect(tanZPort?.position).toEqual([100, 0, 25]);

    // Supplied unit vectors are preserved verbatim (never flipped); default widthAxis follows [-y, x, 0] or [0, 1, 0] when vertical.
    expect(outChecked.definition.connectors[0]).toMatchObject({ position: [100, 0, 25], direction: [1, 0, 0], widthAxis: [0, 1, 0] });
    expect(inChecked.definition.connectors[0]).toMatchObject({ position: [100, 0, 25], direction: [-1, 0, 0], widthAxis: [0, -1, 0] });
    expect(tanYChecked.definition.connectors[0]).toMatchObject({ position: [100, 0, 25], direction: [0, 1, 0], widthAxis: [-1, 0, 0] });
    expect(tanZChecked.definition.connectors[0]).toMatchObject({ position: [100, 0, 25], direction: [0, 0, 1], widthAxis: [0, 1, 0] });
    expect(outPort).toMatchObject({ position: [100, 0, 25], direction: [1, 0, 0] });
    expect(inPort).toMatchObject({ position: [100, 0, 25], direction: [-1, 0, 0] });
    expect(tanYPort).toMatchObject({ position: [100, 0, 25], direction: [0, 1, 0] });
    expect(tanZPort).toMatchObject({ position: [100, 0, 25], direction: [0, 0, 1] });

    // Placement warnings are non-blocking: outward is clean, inward warns that it faces into the body.
    expect(outChecked.warnings).toEqual([]);
    expect(inChecked.warnings).toHaveLength(1);
    expect(inChecked.warnings[0]).toMatch(/Inward faces into the part \(7\.87 in of body ahead of it\)/);

    // At the exact face centre, tangent reach (50 mm / 25 mm) equals half the body depth along that axis (strict >), so no warning fires;
    // offsetting behind centre along the tangent direction (reach 60 mm > 50 mm) triggers the same inward-facing warning.
    expect(tanYChecked.warnings).toEqual([]);
    expect(tanZChecked.warnings).toEqual([]);
    expect(tanOffChecked.warnings).toHaveLength(1);
    expect(tanOffChecked.warnings[0]).toMatch(/Tangent offset faces into the part/);
  });

  test("parts.connectorAt reports the same world origin and distinct world directions for outward, inward, and tangent ports", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type"] },
      parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
        const box = makeBoxPart()
          .connectorAt({ ...basePort, id: "outward", label: "Outward", facing: [1, 0, 0] })
          .connectorAt({ ...basePort, id: "inward", label: "Inward", facing: [-1, 0, 0] })
          .connectorAt({ ...basePort, id: "tangent", label: "Tangent", facing: [0, 1, 0] });
        const typeId = "test:connector-at-box";
        ctx.edit({ type: "save_part_types", types: [{ typeId, definition: box.build() }] });
        const unrotated = equipment.place(ctx, { level, type: typeId, at: { x: mm(1000), y: mm(2000) }, mark: "BOX-0" });
        const rotated = equipment.place(ctx, { level, type: typeId, at: { x: mm(1000), y: mm(3000) }, rotationDeg: 90, mark: "BOX-90" });

        const vec = (v: { readonly x: number; readonly y: number; readonly z: number } | null) =>
          v ? [Math.round(v.x * 1e6) / 1e6 + 0, Math.round(v.y * 1e6) / 1e6 + 0, Math.round(v.z * 1e6) / 1e6 + 0] : null;
        const summarize = (partId: string, portId: string) => {
          const c = parts.connectorAt(ctx, partId, portId);
          const step = c.ahead(mm(100));
          return {
            x: Math.round(units.in_(c.x, "mm") * 1000) / 1000,
            y: Math.round(units.in_(c.y, "mm") * 1000) / 1000,
            z: Math.round(units.in_(c.z, "mm") * 1000) / 1000,
            direction: vec(c.direction),
            widthAxis: vec(c.widthAxis),
            headingDeg: c.headingDeg,
            aheadX: Math.round(units.in_(step.x, "mm") * 1000) / 1000,
            aheadY: Math.round(units.in_(step.y, "mm") * 1000) / 1000,
          };
        };

        ctx.report("frames", {
          unrotated: {
            outward: summarize(unrotated.id, "outward"),
            inward: summarize(unrotated.id, "inward"),
            tangent: summarize(unrotated.id, "tangent"),
          },
          rotated: {
            outward: summarize(rotated.id, "outward"),
            inward: summarize(rotated.id, "inward"),
            tangent: summarize(rotated.id, "tangent"),
          },
        });
      },
    });

    const empty: ModelState = { modelId: "connector-frames", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
    const result = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "connector-frames-test" }));
    expect(result.kind).toBe("edits");
    if (result.kind !== "edits") return;

    // Confirm all generated edit commands commit cleanly to the kernel too.
    let applied = empty;
    const cmds = result.batches.flatMap((b) => b.commands);
    expect(cmds.length).toBeGreaterThan(0);
    for (const cmd of cmds) {
      const committed = withUpgradePolicy(() => true, () => executeCommand(applied, cmd));
      expect(committed.ok).toBe(true);
      if (committed.ok) applied = committed.model;
    }

    const frames = result.report?.find((r) => r.label === "frames")?.value as {
      unrotated: Record<string, { x: number; y: number; z: number; direction: number[]; widthAxis: number[]; headingDeg: number | null; aheadX: number; aheadY: number }>;
      rotated: Record<string, { x: number; y: number; z: number; direction: number[]; widthAxis: number[]; headingDeg: number | null; aheadX: number; aheadY: number }>;
    };

    expect(frames.unrotated.outward).toEqual({ x: 1100, y: 2000, z: 25, direction: [1, 0, 0], widthAxis: [0, 1, 0], headingDeg: 0, aheadX: 1200, aheadY: 2000 });
    expect(frames.unrotated.inward).toEqual({ x: 1100, y: 2000, z: 25, direction: [-1, 0, 0], widthAxis: [0, -1, 0], headingDeg: 180, aheadX: 1000, aheadY: 2000 });
    expect(frames.unrotated.tangent).toEqual({ x: 1100, y: 2000, z: 25, direction: [0, 1, 0], widthAxis: [-1, 0, 0], headingDeg: 90, aheadX: 1100, aheadY: 2100 });

    expect(frames.rotated.outward).toEqual({ x: 1000, y: 3100, z: 25, direction: [0, 1, 0], widthAxis: [-1, 0, 0], headingDeg: 90, aheadX: 1000, aheadY: 3200 });
    expect(frames.rotated.inward).toEqual({ x: 1000, y: 3100, z: 25, direction: [0, -1, 0], widthAxis: [1, 0, 0], headingDeg: 270, aheadX: 1000, aheadY: 3000 });
    expect(frames.rotated.tangent).toEqual({ x: 1000, y: 3100, z: 25, direction: [-1, 0, 0], widthAxis: [0, -1, 0], headingDeg: 180, aheadX: 900, aheadY: 3100 });
  });
});
