/** @jest-environment node */
import { DEFAULT_SETTINGS, connectorFit, executeCommand, partDefinition, reviewNativeSubsystem, type BimElement, type Command, type ConnectorFacing, type ModelState, type PartTypeDefinition, type Revision } from "../src";

/** Two parts, each with one connector 34 mm out and 12 mm across, 10 mm above Level 2 at 3048. */
function model(facing: readonly [number, number, number], other: readonly [number, number, number] = facing): ModelState {
  const level = (id: string, elevationMm: number) => ({ id, version: 1, authoredRev: {}, kind: "level", name: id, elevationMm }) as unknown as BimElement;
  let m: ModelState = { modelId: "connector-fit", revision: 1 as Revision, elements: { L1: level("L1", 0), L2: level("L2", 3048) }, connections: [], settings: DEFAULT_SETTINGS };
  for (const [id, direction] of [["plug", facing], ["home", other]] as const) {
    const partType = partDefinition("Synthetic interface", {
      typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], symbol: [{ kind: "rect", center: [0, 0], size: [68, 40] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test-1" },
      geometry: [{ kind: "box", center: [0, 0, 2], size: [68, 40, 4] }],
      connectors: [{ id: "port", label: "Port", domain: "electrical", systemKind: "power", shape: "none", position: [34, 12, 2], direction: [...direction] }],
    });
    const result = executeCommand(m, { type: "place_part", partId: id, typeId: `${id}-type`, partType, levelId: "L2", position: { x: 5000, y: 4000 }, offsetMm: 10, rotationDeg: 0, mark: id.toUpperCase() });
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  }
  return m;
}
const change = (m: ModelState, id: string, patch: object): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...m.elements[id], ...patch } as unknown as BimElement } });
const fit = (m: ModelState, facing: ConnectorFacing = "same", toleranceMm = 0.1, port = "port") =>
  connectorFit(m, { from: { elementId: "plug", port }, to: { elementId: "home", port }, facing, toleranceMm, toleranceDeg: 1 });

test("reads both in the model, height of the level included", () => {
  expect(fit(model([1, 0, 0]))).toEqual({
    result: "pass", offByMm: 0, turnedDeg: 0,
    from: { atMm: { x: 5034, y: 4012, z: 3060 }, direction: { x: 1, y: 0, z: 0 } }, to: { atMm: { x: 5034, y: 4012, z: 3060 }, direction: { x: 1, y: 0, z: 0 } },
  });
});

test.each(["plug", "home", "plug-type", "home-type", "L2"])("a deleted %s leaves no connector fit to measure", (id) => {
  const m = model([1, 0, 0]);
  expect(fit(change(m, id, { deleted: true }))).toEqual({ result: "unknown", reason: expect.any(String) });
  expect(fit(change(m, id, { deleted: false }))).toMatchObject({ result: "pass", offByMm: 0 });
});

test("the angle is right near 1 degree whichever way the parts stand, and unknown only at the limit", () => {
  const wrong: unknown[] = [];
  for (const facing of [[1, 0, 0], [0.6, 0.8, 0], [1, 1, 1], [0.3, 0.2, -0.9]] as const) {
    const m = model(facing), flat = Math.hypot(facing[0], facing[1]) / Math.hypot(...facing);
    for (let base = 0; base < 360; base += 7) for (const turned of [0, 0.5, 0.99, 0.999, 1.001, 1.002, 1.01]) {
      // How much a turn about the vertical tips a slanted direction, and the turn that makes `turned` of it.
      const turn = (2 * Math.asin(Math.sin((turned * Math.PI) / 360) / flat) * 180) / Math.PI;
      const got = fit(change(change(m, "plug", { rotationDeg: base + turn }), "home", { rotationDeg: base }), "same", 5);
      if (got.result !== (turned < 1 ? "pass" : "fail") || !("turnedDeg" in got) || Math.abs(got.turnedDeg - turned) > 0.0002) wrong.push([facing, base, turned, got.result]);
    }
  }
  expect(wrong).toEqual([]);
  expect(fit(change(model([1, 0, 0]), "plug", { rotationDeg: 1 }), "same", 5)).toMatchObject({ result: "unknown", turnedDeg: 1, reason: expect.stringContaining("Too close") });
});

test("a distance on the limit is unknown, and either side of it is not", () => {
  const m = model([1, 0, 0]);
  expect([0.09, 0.1, 0.11].map((x) => fit(change(m, "home", { position: { x: 5000 + x, y: 4000 } })).result)).toEqual(["pass", "unknown", "fail"]);
});

test("mounts an off-axis connector before the plan turn, then adds the level and base height", () => {
  const m = change(model([1, 0, 0]), "plug", { mount: "on_side", rotationDeg: 90 });
  // Local (34, 12, 2) becomes (-2, 12, 34) on its side, then (-12, -2, 34) in plan.
  expect(fit(m)).toMatchObject({
    result: "fail", offByMm: expect.closeTo(Math.hypot(46, 14, 32), 3), turnedDeg: 90,
    from: { atMm: { x: 4988, y: 3998, z: 3092 }, direction: { x: 0, y: 0, z: 1 } },
  });
});

test("checks the named fitting port in its own level frame and refuses missing or indeterminate directions", () => {
  const from = { elementId: "plug", port: "port" };
  const to = { kind: "run_end", elementId: "piece", port: "out" } as const;
  const check = (m: ModelState) => connectorFit(m, { from, to, facing: "opposed", toleranceMm: 1, toleranceDeg: 1 });
  const base = model([1, 0, 0]);
  const position = { x: 5034, y: 4012, z: 3060 };
  const end = { id: "out", position, direction: { x: -1, y: 0, z: 0 } };
  const fitted = change(base, "piece", { kind: "run_fitting", id: "piece", levelId: "L1", ports: [
    { ...end, id: "in", direction: { x: 1, y: 0, z: 0 } }, end,
  ] });
  expect(check(fitted)).toMatchObject({ result: "pass", offByMm: 0, turnedDeg: 0 });
  expect(check(change(fitted, "piece", { deleted: true }))).toEqual({ result: "unknown", reason: expect.stringContaining("piece") });
  expect(check(change(fitted, "L1", { deleted: true }))).toEqual({ result: "unknown", reason: expect.stringContaining("level") });
  expect(check(change(fitted, "piece", { levelId: "gone" }))).toMatchObject({ result: "unknown", reason: expect.stringContaining("level") });
  expect(check(change(fitted, "piece", { ports: [{ ...end, direction: { x: 0, y: 0, z: 0 } }] }))).toMatchObject({ result: "unknown" });
  expect(check(change(fitted, "piece", { kind: "run_segment", flex: { path: [position] } }))).toMatchObject({ result: "unknown", reason: expect.stringContaining("flexible") });
  expect(check(base)).toMatchObject({ result: "unknown" });
});

test("never measures a different port or guesses a direction from incomplete route geometry", () => {
  const from = { elementId: "plug", port: "port" };
  const check = (m: ModelState, port = "end") => connectorFit(m, {
    from, to: { kind: "run_end", elementId: "piece", port }, facing: "opposed", toleranceMm: 1, toleranceDeg: 1,
  });
  const base = model([1, 0, 0], [-1, 0, 0]);
  const end = { x: 5034, y: 4012, z: 3060 };
  const start = { ...end, x: 6034 };
  const run = change(base, "piece", { id: "piece", kind: "run_segment", levelId: "L1", start, end, links: {} });
  expect(check(run)).toMatchObject({ result: "pass", offByMm: 0, turnedDeg: 0 });
  expect(check(change(run, "piece", { deleted: true }))).toEqual({ result: "unknown", reason: expect.stringContaining("piece") });
  expect(check(change(run, "L1", { deleted: true }))).toEqual({ result: "unknown", reason: expect.stringContaining("level") });
  // Missing coordinates can otherwise be coerced into a usable direction.
  expect(check(change(run, "piece", { start: { ...start, x: "6034" } }))).toMatchObject({ result: "unknown" });
  expect(check(change(run, "piece", { start: undefined }))).toMatchObject({ result: "unknown" });
  expect(check(change(run, "piece", { start: end }))).toMatchObject({ result: "unknown" });
  expect(check(change(run, "piece", { id: "home", levelId: "L2" }), "port")).toMatchObject({ result: "unknown" });
  const port = { id: "out", position: end, direction: { x: -1, y: 0, z: 0 } };
  for (const ports of [[{ ...port, direction: undefined }], [{ ...port, position: null }], [port, port], [null], undefined]) {
    expect(check(change(run, "piece", { kind: "run_fitting", ports }), "out")).toMatchObject({ result: "unknown" });
  }
});

test("a part on another level is off by the height between them", () => {
  expect(fit(change(model([1, 0, 0]), "home", { levelId: "L1" }))).toMatchObject({ result: "fail", offByMm: 3048 });
});

test("what isn't there to measure is unknown, never a pass", () => {
  const m = change(model([1, 0, 0]), "home", { levelId: "L1", offsetMm: 10 });
  const { L2: _gone, ...noLevel } = m.elements;
  for (const [broken, reason] of [
    [{ ...m, elements: noLevel }, "PLUG's level isn't in this model"],
    [change(m, "L2", { elevationMm: null }), "PLUG's level isn't in this model or has no height"],
    [change(m, "plug", { offsetMm: null }), "no usable place"],
    [change(m, "plug", { typeId: "gone" }), "PLUG's part type"],
    [change(m, "plug", { kind: "note" }), "plug isn't a placed part"],
  ] as const) expect(fit(broken as ModelState)).toEqual({ result: "unknown", reason: expect.stringContaining(reason) });
  expect(fit(m, "same", 0.1, "absent")).toEqual({ result: "unknown", reason: 'PLUG has no connector "absent".' });
  expect(fit(m, "same", NaN)).toMatchObject({ result: "unknown" });
  expect(connectorFit(m, { from: { elementId: "plug", port: "port" }, to: { elementId: "plug", port: "port" }, facing: "same", toleranceMm: 1, toleranceDeg: 1 })).toMatchObject({ result: "unknown" });
});

/** Two of one type at the same place: "fixed" doesn't move, and the others stand where the type's formula or parameter puts them. */
function sized(plug: Record<string, number>, home: Record<string, number>): ModelState {
  let m: ModelState = { ...model([1, 0, 0]), elements: { L2: model([1, 0, 0]).elements["L2"] as BimElement } };
  type Port = PartTypeDefinition["connectors"][number];
  const at = (id: string, x: Port["position"][0]): Port => ({ id, label: id, domain: "electrical", systemKind: "power", shape: "none", position: [x, 0, 0], direction: [1, 0, 0] });
  const partType = partDefinition("Synthetic sizes", {
    typeName: "Sized", category: "generic", typeParams: [], typeValues: {}, symbol: [{ kind: "rect", center: [0, 0], size: [68, 40] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test-1" },
    instanceParams: [{ name: "n", label: "Count", kind: "number", default: 4 }, { name: "reach", label: "Reach", kind: "length" }],
    geometry: [{ kind: "box", center: [0, 0, 2], size: [68, 40, 4] }],
    connectors: [at("divided", { formula: "100 / n" }), at("rooted", { formula: "sqrt(n)" }), at("reached", { param: "reach" }), at("fixed", 0)],
  });
  const run = (command: Command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(result.error.message);
    m = result.model;
  };
  for (const [partId, values] of [["plug", plug], ["home", home]] as const) {
    run({ type: "place_part", partId, typeId: "sized", ...(partId === "plug" ? { partType } : {}), levelId: "L2", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: partId.toUpperCase() });
    if (Object.keys(values).length) run({ type: "set_parameters", scope: "instance", id: partId, values });
  }
  return m;
}

test("a connector whose formula has no value is unknown with the formula's reason, and the others are still measured", () => {
  const zero = sized({ n: 0 }, {});
  expect(fit(zero, "same", 0.1, "divided")).toEqual({ result: "unknown", reason: `Connector "divided" on PLUG can't be worked out: Division by zero.` });
  expect(fit(sized({ n: -1 }, {}), "same", 0.1, "rooted")).toEqual({ result: "unknown", reason: expect.stringContaining("Square root of a negative number") });
  expect(fit(zero, "same", 0.1, "fixed")).toMatchObject({ result: "pass", offByMm: 0 });
  expect(fit(sized({}, {}), "same", 0.1, "divided")).toMatchObject({ result: "pass", offByMm: 0 });
});

test("a connector placed by a length nobody filled in is unknown, not at 0", () => {
  expect(fit(sized({}, { reach: 0 }), "same", 0.1, "reached")).toEqual({ result: "unknown", reason: `Connector "reached" on PLUG can't be worked out: Reach isn't filled in with a number.` });
  expect(fit(sized({ reach: 0 }, { reach: 0 }), "same", 0.1, "reached")).toMatchObject({ result: "pass", offByMm: 0 });
});

test("a place too far out for its last digits to be true is unknown", () => {
  const apart = (x: number) => { const m = model([1, 0, 0]); return change(change(m, "plug", { position: { x, y: 0 } }), "home", { position: { x: x + 0.4, y: 0 } }); };
  expect([1e6, 1e9, 9e10].map((x) => fit(apart(x)).result)).toEqual(["fail", "fail", "fail"]);
  expect(fit(apart(1e17))).toEqual({ result: "unknown", reason: 'Connector "port" on PLUG is too far out to measure.' });
  expect(fit(change(model([1, 0, 0]), "L2", { elevationMm: 1e17 })).result).toBe("unknown");
});

test("ports that face each other fit as opposed, as reviewNativeSubsystem says, and not as same", () => {
  const said = (m: ModelState) => {
    const zoned = ["plug", "home"].reduce((next, id) => change(next, id, { partition: { level: "L2", zone: "z", discipline: "electrical" } }), m);
    const pose = { atMm: { x: 5000, y: 4000, z: 10 }, rotationDeg: 0, toleranceMm: 0.1, toleranceDeg: 1 };
    return reviewNativeSubsystem(zoned, {
      id: "r", members: ["plug", "home"].map((id) => ({ id, role: "end", typeId: `${id}-type`, levelId: "L2", zone: "z", pose })),
      interfaces: [{ id: "i", kind: "attachment", connectorDomain: "electrical", service: "power", from: { elementId: "plug", port: "port" }, to: { elementId: "home", port: "port" }, toleranceMm: 0.1, toleranceDeg: 1 }],
    }).interfaces[0]?.geometry;
  };
  const meeting = model([1, 0, 0], [-1, 0, 0]), flush = model([1, 0, 0]);
  expect([said(meeting), fit(meeting, "opposed").result, fit(meeting, "same").result]).toEqual(["verified", "pass", "fail"]);
  expect([said(flush), fit(flush, "opposed").result, fit(flush, "same").result]).toEqual(["incompatible", "fail", "pass"]);
});
