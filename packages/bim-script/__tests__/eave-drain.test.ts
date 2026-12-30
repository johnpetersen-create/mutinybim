/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, canonicalJson, portInfoIn, type PartConnector } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { checks, defineScript, plumbing, runScript, sliceModel, units, type EaveDrainSpec, type ScriptContext } from "../src";

installFirstPartyAddOns();
const { mm } = units;
const point = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const spec: EaveDrainSpec = {
  id: "south", roof: "shed", facetIndex: 0, edgeIndex: 0, outlet: point(2000, 0),
  gutter: { width: mm(180), depth: mm(120), thickness: mm(2) },
  pipe: { nominal: units.in(3), material: "pvc" }, systemId: "rain",
  termination: { kind: "connect", elementId: "inlet", port: "in" },
};

function fixture(connector: Partial<PartConnector> = {}, x = 2000, form = "shed") {
  const m = twoLevels();
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId: "shed", levelId: "L2",
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 3000 }, { x: 0, y: 3000 }] },
    size: { thicknessMm: 150 },
    values: { "architecture.roof_form": form, "architecture.slope_rise": 0.2,
      "architecture.slope_direction_deg": 90, "architecture.base_offset_mm": 800 },
  });
  m.ok({
    type: "place_part", partId: "inlet", typeId: "inlet-type", levelId: "L1", position: { x, y: -90 },
    partType: {
      familyName: "Synthetic inlet", typeName: "Receiving port", category: "plumbing_fixture",
      typeParams: [], typeValues: {}, instanceParams: [], source: { kind: "script" }, tagFields: [],
      geometry: [{ kind: "box", size: [200, 200, 100], center: [0, 0, 50] }], symbol: [{ kind: "rect", size: [200, 200], center: [0, 0] }],
      connectors: [{ id: "in", label: "Inlet", domain: "pipe", systemKind: "storm", shape: "round", diameter: 76.2,
        position: [0, 0, 100], direction: [0, 0, 1], flowDirection: "in", ...connector }],
    },
  });
  return m;
}

async function preview(m: Log, run: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run });
  const slice = sliceModel(m.head, script.manifest.reads, [], SERVER_FEATURES);
  return runScript(script, { slice, values: {}, scriptHash: "sha256:eave-drain" });
}

it("previews one edit, returns every storey piece, and lands reciprocal gravity joins on the selected storm inlet", async () => {
  const m = fixture();
  const before = canonicalJson(m.head.elements);
  const output = await preview(m, ctx => {
    const result = plumbing.drainEave(ctx, spec);
    expect(result).toMatchObject({
      gutterId: "south-gutter", outlet: { elementId: "south-gutter", port: "out" }, downpipeIds: ["south-s1", "south-s2"],
      eave: { start: point(0, 0), end: point(6000, 0) },
      // Half the 180 mm gutter outside the edge, flush with the top of the 150 mm roof.
      rim: { outward: mm(90), above: mm(150) },
      termination: { kind: "connected", elementId: "inlet", port: "in" },
    });
  });
  expect(canonicalJson(m.head.elements)).toBe(before);
  if (output.kind !== "edits") throw new Error("Missing drainage preview");
  expect(output.batches).toHaveLength(1);
  expect(output.batches[0]!.commands.map(c => c.type)).toEqual(["place_part", "route_run"]);
  const change = m.ok(output.batches[0]!);
  expect(m.head.elements["south-gutter"]).toMatchObject({
    position: { x: 2000, y: -90 }, offsetMm: 830,
    values: { roof_id: "shed", facet_index: 0, edge_index: 0, outlet_station: 2000 },
  });
  expect(m.head.elements["south-gutter-type"]).toMatchObject({ definition: {
    symbol: [{ kind: "rect", size: [6000, 180], center: [1000, 0] }, { kind: "circle", radius: 38.1 }],
    connectors: [{ systemKind: "storm", domain: "pipe", flowDirection: "out", diameter: 76.2 }],
  } });
  const port = (id: string, name: string) => portInfoIn(m.head.elements, { elementId: asElementId(id), port: name }, "L1");
  for (const [above, from, below, to, z] of [
    ["south-gutter", "out", "south-s1", "start", 4830],
    ["south-s1", "end", "south-s2", "start", 4000],
    ["south-s2", "end", "inlet", "in", 100],
  ] as const) {
    const position = { x: 2000, y: -90, z };
    expect(port(above, from)).toMatchObject({ position, direction: { z: -1 }, link: { elementId: below, port: to } });
    expect(port(below, to)).toMatchObject({ position, direction: { z: 1 }, link: { elementId: above, port: from } });
  }
  m.ok({ type: "undo", revision: change.revision });
  expect(Object.keys(m.head.elements).sort()).toEqual(["L1", "L2", "inlet", "inlet-type", "shed"]);
  expect(m.head.elements.inlet).not.toHaveProperty("links.in");
});

it("reports an intentionally open end on the final piece and leaves even an aligned inlet alone", async () => {
  const m = fixture();
  const output = await preview(m, ctx => {
    plumbing.drainEave(ctx, { ...spec, termination: { kind: "open", drop: mm(4200) } });
  });
  expect(output.report).toMatchObject([{ label: "Intentionally open downpipe", value: {
    termination: { kind: "intentionally_open", elementId: "south-s2", port: "end" },
  } }]);
  if (output.kind !== "edits") throw new Error("Missing open preview");
  m.ok(output.batches[0]!);
  expect(portInfoIn(m.head.elements, { elementId: asElementId("south-s2"), port: "end" }, "L1")?.position).toEqual({ x: 2000, y: -90, z: 630 });
  expect(m.head.elements["south-s2"]).not.toHaveProperty("links.end");
  expect(m.head.elements["inlet"]).not.toHaveProperty("links.in");
  expect(m.head.elements["south-gutter"]).toMatchObject({ values: { termination_intent: "intentionally_open" } });
});

it("checks which gable facet owns the selected edge and offsets the gutter outwards on a reversed edge", async () => {
  const m = fixture({}, 2000, "gable");
  const north = { ...spec, edgeIndex: 2, outlet: point(2000, 3000), termination: { kind: "open", drop: mm(1500) } } as const;
  await expect(preview(m, ctx => { plumbing.drainEave(ctx, north); })).rejects.toThrow(/facetIndex/);
  const output = await preview(m, ctx => { plumbing.drainEave(ctx, { ...north, facetIndex: 1 }); });
  if (output.kind !== "edits") throw new Error("Missing gable preview");
  m.ok(output.batches[0]!);
  expect(m.head.elements["south-gutter"]).toMatchObject({
    position: { x: 2000, y: 3090 }, values: { facet_index: 1, edge_index: 2, outlet_station: 4000 },
  });
});

it("hangs the gutter from the selected zone and checks its rim at that height", async () => {
  const m = twoLevels();
  // Both planes meet at 600 mm. The southern one starts 300 mm higher.
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId: "shed", levelId: "L2",
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 3000 }, { x: 0, y: 3000 }] },
    size: { thicknessMm: 150 },
    values: {
      "architecture.base_offset_mm": 800,
      "architecture.slope_zone_1": JSON.stringify({ outline: [[0, 0], [6000, 0], [6000, 1500], [0, 1500]], rise: 0.2, directionDeg: 90, aboveMm: 300 }),
      "architecture.slope_zone_2": JSON.stringify({ outline: [[0, 1500], [6000, 1500], [6000, 3000], [0, 3000]], rise: 0.4, directionDeg: 270 }),
    },
  });
  const output = await preview(m, ctx => {
    plumbing.drainEave(ctx, { ...spec, termination: { kind: "open", drop: mm(1000) } });
  });
  if (output.kind !== "edits") throw new Error("Missing gutter preview");
  m.ok(output.batches[0]!);
  // 800 base + 300 zone + 150 roof - 120 gutter depth.
  expect(m.head.elements["south-gutter"]).toMatchObject({ offsetMm: 1130 });
  expect(portInfoIn(m.head.elements, { elementId: asElementId("south-s1"), port: "end" }, "L2")?.position.z).toBe(130);
  await preview(m, ctx => {
    const saved = { roofId: spec.roof, facetIndex: 0, eave: { start: point(0, 0), end: point(6000, 0) }, gutterIds: ["south-gutter"] };
    const rim = { outward: mm(90), above: mm(150) };
    const coverage = checks.gutterCoverage(ctx, { ...saved, rim });
    ctx.report("Gutter", coverage);
    expect(coverage).toMatchObject({ status: "pass", coveredLength: mm(6000) });
    expect(checks.gutterCoverage(ctx, { ...saved, rim: { ...rim, above: mm(450) } })).toMatchObject({
      status: "warning", ignoredGutterIds: ["south-gutter"],
    });
  });
});

function withStormRun() {
  const m = fixture();
  m.ok({ type: "route_run", idPrefix: "below", levelId: "L1", domain: "pipe", system: { id: "rain", kind: "storm" },
    size: { shape: "pipe", nominalMm: 76.2, material: "pvc" }, elevationMm: 1000,
    points: [],
    to: { kind: "part", partId: "inlet", connectorId: "in" } });
  return m;
}

const intoRun = { ...spec, termination: { kind: "connect", elementId: "below-s1", port: "start" } } as const;

it("refuses an occupied port and leaves both sides of the existing connection alone", async () => {
  const m = withStormRun(), before = canonicalJson(m.head);
  await expect(preview(m, ctx => { plumbing.drainEave(ctx, spec); })).rejects.toThrow(/already connected/);
  expect(canonicalJson(m.head)).toBe(before);
});

it("refuses a load point or capped inlet even though neither has a pipe link", async () => {
  const m = withStormRun();
  m.ok({ type: "create_load_point", points: [{ hostId: "below-s1", port: "start" }] });
  await expect(preview(m, ctx => { plumbing.drainEave(ctx, intoRun); })).rejects.toThrow(/load point/);
  const capped = fixture();
  capped.ok({ type: "set_parameters", id: "inlet", scope: "instance", connectorDispositions: { in: { status: "capped" } } });
  await expect(preview(capped, ctx => { plumbing.drainEave(ctx, spec); })).rejects.toThrow(/free storm inlet/);
});

it("continues an explicitly named open vertical storm run on another level", async () => {
  const m = withStormRun();
  const output = await preview(m, ctx => {
    plumbing.drainEave(ctx, intoRun);
  });
  if (output.kind !== "edits") throw new Error("Missing connected preview");
  m.ok(output.batches[0]!);
  expect(m.head.elements["below-s1"]).toMatchObject({ links: { start: { elementId: "south-s2", port: "end" } } });
});

it.each([
  ["misspelt system", { sytemId: "storm" }, /"sytemId".*"systemId"/],
  ["misspelt gutter depth", { gutter: { ...spec.gutter, depht: mm(200) } }, /"depht".*"depth"/],
  ["misspelt nominal size", { pipe: { ...spec.pipe, nomial: mm(100) } }, /"nomial".*"nominal"/],
  ["misspelt outlet port", { termination: { ...spec.termination, prot: "in" } }, /"prot".*"port"/],
  ["off the edge", { outlet: point(2000, 30) }, /off the selected eave/],
  ["past the end", { outlet: point(6010, 0) }, /off the selected eave/],
  ["wrong facet", { facetIndex: 1 }, /facetIndex/],
  ["missing edge", { edgeIndex: undefined }, /edgeIndex/],
  ["high edge", { edgeIndex: 2, outlet: point(2000, 3000) }, /low eave/],
  ["rake", { edgeIndex: 1 }, /low eave/],
  ["undersized channel", { gutter: { ...spec.gutter, width: mm(50) } }, /leave room/],
  ["missing intent", { termination: undefined }, /explicitly/],
  ["mixed intent", { termination: { kind: "open", drop: mm(100), port: "in" } }, /explicitly/],
] as const)("refuses %s without edits", async (_, change, reason) => {
  const m = fixture(), before = canonicalJson(m.head);
  await expect(preview(m, ctx => { plumbing.drainEave(ctx, { ...spec, ...change } as EaveDrainSpec); })).rejects.toThrow(reason);
  expect(canonicalJson(m.head)).toBe(before);
});

it.each([
  ["sanitary", { systemKind: "sanitary" }, 2000],
  ["mismatched size", { diameter: 50 }, 2000],
  ["outflow", { flowDirection: "out" }, 2000],
  ["side facing", { direction: [1, 0, 0] }, 2000],
  ["offset", {}, 2001],
] as const)("refuses a %s target without falling back to an open drop", async (_, change, x) => {
  const m = fixture(change as Partial<PartConnector>, x), before = canonicalJson(m.head);
  await expect(preview(m, ctx => { plumbing.drainEave(ctx, spec); })).rejects.toThrow(/storm inlet/);
  expect(canonicalJson(m.head)).toBe(before);
});

it("stages neither gutter nor type when the router refuses a short leg, even when the script catches it", async () => {
  const m = fixture();
  const output = await preview(m, ctx => {
    expect(() => plumbing.drainEave(ctx, { ...spec, termination: { kind: "open", drop: mm(0.1) } })).toThrow(/below|short|leg/i);
    ctx.report("Caught refusal", true);
  });
  expect(output).toMatchObject({ report: [{ label: "Caught refusal" }], batches: [] });
});

it.each([7, 30, 61])("drains the eave of a building turned %s degrees", async deg => {
  const m = twoLevels(), t = deg * Math.PI / 180;
  const turn = (x: number, y: number) => ({ x: x * Math.cos(t) - y * Math.sin(t), y: x * Math.sin(t) + y * Math.cos(t) });
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId: "shed", levelId: "L2",
    placement: { kind: "area", outline: [turn(0, 0), turn(6000, 0), turn(6000, 3000), turn(0, 3000)] }, size: { thicknessMm: 150 },
    values: { "architecture.roof_form": "shed", "architecture.slope_rise": 0.2, "architecture.slope_direction_deg": 90 + deg, "architecture.base_offset_mm": 800 },
  });
  const outlet = turn(2000, 0), axis = turn(2000, -90);
  const output = await preview(m, ctx => {
    plumbing.drainEave(ctx, { ...spec, outlet: point(outlet.x, outlet.y), termination: { kind: "open", drop: mm(1500) } });
  });
  if (output.kind !== "edits") throw new Error("Missing turned preview");
  m.ok(output.batches[0]!);
  const gutter = m.head.elements["south-gutter"];
  if (gutter?.kind !== "part") throw new Error("Missing gutter");
  expect(gutter.position.x).toBeCloseTo(axis.x, 2);
  expect(gutter.position.y).toBeCloseTo(axis.y, 2);
  expect(gutter.rotationDeg).toBeCloseTo(deg, 3);
});

/** A shed roof turned about the origin with an inlet under the outlet station. The model keeps every point to 0.001 mm. */
function turnedFixture(deg: number, station: number, rise: number) {
  const m = twoLevels(), t = deg * Math.PI / 180;
  const turn = (x: number, y: number) => ({ x: x * Math.cos(t) - y * Math.sin(t), y: x * Math.sin(t) + y * Math.cos(t) });
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId: "shed", levelId: "L2",
    placement: { kind: "area", outline: [turn(0, 0), turn(6000, 0), turn(6000, 3000), turn(0, 3000)] }, size: { thicknessMm: 150 },
    values: { "architecture.roof_form": "shed", "architecture.slope_rise": rise, "architecture.slope_direction_deg": 90 + deg, "architecture.base_offset_mm": 800 },
  });
  const source = fixture().head.elements["inlet-type"];
  if (source?.kind !== "part_type") throw new Error("Missing inlet type");
  m.ok({ type: "place_part", partId: "inlet", typeId: "inlet-type", levelId: "L1", position: turn(station, -90), rotationDeg: deg, partType: source.definition });
  const outlet = turn(station, 0);
  return { m, outlet: point(outlet.x, outlet.y) };
}

it.each([
  ["a steep roof", 0.35, 2000, 6],
  ["an outlet rounded off the saved edge", 39.1, 5377.25, 0.2],
  ["an inlet rounded off the outlet axis", 18.95, 5377.25, 0.2],
])("connects a turned eave with %s, plumb to the inlet", async (_, deg, station, rise) => {
  const { m, outlet } = turnedFixture(deg, station, rise);
  const output = await preview(m, ctx => { plumbing.drainEave(ctx, { ...spec, outlet }); });
  if (output.kind !== "edits") throw new Error("Missing turned preview");
  m.ok(output.batches[0]!);
  expect(m.head.elements.inlet).toMatchObject({ links: { in: { elementId: "south-s2", port: "end" } } });
  for (const id of ["south-s1", "south-s2"]) {
    const piece = m.head.elements[id];
    if (piece?.kind !== "run_segment") throw new Error("Missing downpipe");
    expect({ x: piece.start.x, y: piece.start.y }).toEqual({ x: piece.end.x, y: piece.end.y });
  }
  // Rounding is all it forgives. An outlet 0.01 mm off the edge is still refused.
  const t = deg * Math.PI / 180;
  const off = point(outlet.x.value * 1000 + 0.01 * Math.sin(t), outlet.y.value * 1000 - 0.01 * Math.cos(t));
  await expect(preview(turnedFixture(deg, station, rise).m, ctx => { plumbing.drainEave(ctx, { ...spec, outlet: off }); })).rejects.toThrow(/off the selected eave/);
});

it("draws a gutter past the roof edge without reporting it as misplaced equipment", async () => {
  const m = fixture();
  const output = await preview(m, ctx => { plumbing.drainEave(ctx, spec); });
  if (output.kind !== "edits") throw new Error("Missing drainage preview");
  m.ok(output.batches[0]!);
  const engine = new LintEngine();
  engine.build(m.head);
  const about = engine.check({ config: DEFAULT_LINT_CONFIG }).filter(f => f.elementIds.includes("south-gutter"));
  expect(about).toEqual([]);
});

it.each([["imperial", `Rectangular 0'-7 1/16" × 0'-4 3/4", 0'-3" outlet`], ["metric", "Rectangular 180 mm × 120 mm, 76 mm outlet"]] as const)("names the gutter type in the model's %s units", async (unitSystem, name) => {
  const m = fixture();
  if (unitSystem === "metric") m.ok({ type: "set_model_unit_system", unitSystem, expected: "imperial" });
  const output = await preview(m, ctx => { plumbing.drainEave(ctx, spec); });
  if (output.kind !== "edits") throw new Error("Missing drainage preview");
  m.ok(output.batches[0]!);
  expect(m.head.elements["south-gutter-type"]).toMatchObject({ definition: { typeName: name } });
});
