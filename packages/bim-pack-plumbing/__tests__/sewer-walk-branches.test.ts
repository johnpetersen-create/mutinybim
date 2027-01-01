/** @jest-environment node */
import { asElementId, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { evaluateCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { defineScript, dryRunScript, plumbing, searchReference, sliceModel, units } from "@permitzip/bim-script";
import { outfallAuditAt, outfallAuditSpec, outfallFixCommand, outfallWalk, outfallWalkFindingsAt } from "../src";
import { drainageRules } from "../src/lint/drainage";
import { DrainageBuilding, SEWER_CONNECTION } from "../../bim-kernel/__tests__/drainage-fixtures";
import { combDrain } from "./sewer-comb-fixture";
import { FT, SewerSite } from "./p13-fixtures";

// Two independent branches on one floor, each joined to its own
// inlet. Only the second branch rises toward the outfall. All data is synthetic.
const OUTFALL = asElementId("outfall");
const TYPE: PartTypeDefinition = {
  ...SEWER_CONNECTION,
  familyName: "Sample drainage node",
  typeName: "Two inlets",
  geometry: [{ kind: "box", center: [0, 200, 0], size: [600, 600, 600] }],
  symbol: [{ kind: "rect", center: [0, 200], size: [600, 600] }],
  connectors: ["a", "b"].map((id, i) => ({
    id,
    label: `Inlet ${id}`,
    domain: "pipe",
    systemKind: "sanitary",
    position: [-300, i * 400, 0],
    direction: [-1, 0, 0],
    shape: "round",
    diameter: 50.8,
    flowDirection: "in",
  })),
};
const SIZE = { shape: "pipe", nominalMm: 50.8, material: "pvc", spec: "dwv_sch40" } as const;
const SYSTEM = { id: "sample-sanitary", kind: "sanitary", name: "Sample sanitary" } as const;
const ORDER = ["falling", "rising"] as const;

function branches(
  order: readonly (typeof ORDER)[number][] = ORDER,
  allFalling = false,
  values: Record<string, number | string | boolean> = { sewer_invert: 2800, sewer_rim: -100, elevation_confidence: "verified" },
): ModelState {
  const s = new DrainageBuilding();
  s.ok({
    type: "place_part",
    partId: OUTFALL,
    typeId: "outfall-type",
    partType: TYPE,
    levelId: "lvl-1",
    position: { x: 6500, y: 12000 },
    offsetMm: 3000,
    mark: "OUTFALL",
    values,
  });
  for (const id of order) {
    const rising = id === "rising";
    s.ok({
      type: "route_run",
      idPrefix: id,
      levelId: "lvl-1",
      domain: "pipe",
      size: SIZE,
      system: SYSTEM,
      elevationMm: 3000,
      slopeInPerFt: 0.25,
      flow: rising && !allFalling ? "against_points" : "with_points",
      points: [{ x: 1200, y: rising ? 12400 : 12000 }],
      to: { kind: "part", partId: OUTFALL, connectorId: rising ? "b" : "a" },
    });
  }
  return s.head;
}

function lint(model: ModelState): Finding[] {
  const engine = new LintEngine(drainageRules);
  engine.build(model, []);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule === "sewer-walk");
}

describe("sewer walk checks every branch (PR #224 + IPC 715.1 & DWV alignment)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it.each([
    { name: "falling branch connected first", order: ORDER },
    { name: "rising branch connected first", order: [...ORDER].reverse() },
  ])("retains the uphill sibling in the walk and lint: $name", ({ order }) => {
    const model = branches(order);
    const falling = outfallWalk(model, asElementId("falling-s1"));
    const rising = outfallWalk(model, asElementId("rising-s1"));
    expect(falling.outfall?.elementId).toBe(OUTFALL);
    expect(falling.profile[0]?.slopeInPerFt).toBeCloseTo(0.25);
    expect(falling.findings).toEqual([]);
    expect(rising.outfall?.elementId).toBe(OUTFALL);
    expect(rising.profile[0]?.slopeInPerFt).toBeCloseTo(-0.25);
    expect(rising.findings).toEqual([expect.objectContaining({ code: "runs_uphill", selectIds: ["rising-s1"] })]);

    expect(outfallWalkFindingsAt(model, OUTFALL)).toEqual(rising.findings);
    expect(lint(model)).toEqual([
      expect.objectContaining({ severity: "error", message: rising.findings[0]?.message, elementIds: ["rising-s1", OUTFALL].sort() }),
    ]);
  });

  it("keeps two falling siblings clear", () => {
    const model = branches(ORDER, true);
    expect(outfallWalkFindingsAt(model, OUTFALL)).toEqual([]);
    expect(lint(model)).toEqual([]);
  });

  it("keeps equal-worded findings and fixes for different branch targets", () => {
    const model = branches(ORDER, true, { sewer_invert: 2800, sewer_rim: 100, elevation_confidence: "verified" });
    const findings = outfallWalkFindingsAt(model, OUTFALL);
    expect(findings).toHaveLength(2);
    expect(findings.map((f) => [f.code, f.selectIds, f.fix?.at]).sort()).toEqual([
      ["backwater_required", ["falling-s1"], "falling-s1"],
      ["backwater_required", ["rising-s1"], "rising-s1"],
    ]);
    expect(new Set(findings.map((f) => f.message)).size).toBe(1);
    expect(lint(model).map((f) => f.elementIds).sort()).toEqual([
      ["falling-s1", OUTFALL],
      ["rising-s1", OUTFALL].sort(),
    ]);
  });

  it("says a missing outfall invert and rim once even when both branches reach it", () => {
    const model = branches(ORDER, true, {});
    const findings = outfallWalkFindingsAt(model, OUTFALL);
    expect(findings.map((f) => [f.code, f.selectIds])).toEqual([
      ["invert_missing", [OUTFALL]],
      ["rim_missing", [OUTFALL]],
    ]);

    // Missing evidence must stay visible on the actual calc sheet, not
    // become a zero datum or a clean outfall report.
    const spec = outfallAuditSpec(model, { subjectId: OUTFALL });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.inputs).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "sewer_invert", unit: "ft", basis: "Missing — set sewer_invert on outfall" }),
      expect.objectContaining({ key: "sewer_rim", unit: "ft", basis: "Missing — set sewer_rim on outfall" }),
    ]));
    const evaluation = evaluateCalcSheet(model, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evaluation) throw new Error(evaluation.refused);
    expect(evaluation.missing).toEqual(expect.arrayContaining([
      expect.stringContaining("OUTFALL invert elevation"),
      expect.stringContaining("OUTFALL rim elevation"),
    ]));
    expect(evaluation.values.invert_margin).not.toEqual(expect.any(Number));
    expect(evaluation.values.rim_margin).not.toEqual(expect.any(Number));
    expect(evaluation.values.passes).not.toBe(1);
  });

  it("offers a valve only on the unprotected head of a shared basement drain", () => {
    const s = new SewerSite();
    s.manhole({ invertFt: -15, rimFt: -2 });
    s.drawDrain();
    const trunk = s.segments[0]!;
    s.ok({
      type: "route_run",
      idPrefix: "side",
      levelId: "lvl-b",
      domain: "pipe",
      size: SIZE,
      system: { id: "san-1", kind: "sanitary", name: "Sanitary" },
      elevationMm: 300,
      points: [
        { x: 10 * FT, y: 10 * FT },
        { x: 10 * FT, y: 0 },
      ],
      to: { kind: "run_branch", segmentId: trunk },
    });
    s.linkToPart("mh-1");
    const side = s.head.elements["side-s1"];
    if (side?.kind !== "run_segment") throw new Error("missing side branch");
    const command = outfallFixCommand(s.head, { label: "Place a valve", places: "backwater_valve", at: side.id }, "valve");
    if ("refused" in command) throw new Error(command.refused);
    s.ok(command);
    const valve = s.head.elements.valve;
    if (valve?.kind !== "part") throw new Error("missing valve");
    const inlet = asElementId("protected-head");
    const model: ModelState = {
      ...s.head,
      elements: {
        ...s.head.elements,
        [inlet]: { ...side, id: inlet, links: { end: { elementId: valve.id, port: "in" } } },
        [valve.id]: { ...valve, links: { in: { elementId: inlet, port: "end" }, out: { elementId: side.id, port: "start" } } },
        [side.id]: { ...side, links: { ...side.links, start: { elementId: valve.id, port: "out" } } },
      },
    };
    expect(outfallWalk(model, inlet).findings).toEqual([]);
    const expected = outfallWalk(model, trunk).findings;
    expect(expected).toEqual([expect.objectContaining({ code: "backwater_required", fix: expect.objectContaining({ at: trunk }) })]);
    expect(outfallWalkFindingsAt(model, asElementId("mh-1"))).toEqual(expected);
    expect(lint(model)).toEqual([expect.objectContaining({ elementIds: [trunk, "mh-1"].sort() })]);
  });

  it("IPC 715.1: flags an above-rim branch draining through a shared backwater valve while keeping the below-rim branch protected", () => {
    const s = new SewerSite();
    s.manhole({ invertFt: -15, rimFt: -2 });
    s.drawDrain();
    const trunk = s.segments[0]!;
    s.linkToPart("mh-1");
    const lastSegId = s.segments[s.segments.length - 1]!;
    const lastSeg = s.head.elements[lastSegId];
    if (lastSeg?.kind !== "run_segment") throw new Error("missing last seg");

    // Put a backwater valve on the shared downstream trunk between trunk and mh-1.
    const cmd = outfallFixCommand(s.head, { label: "Place a valve", places: "backwater_valve", at: lastSeg.id }, "shared-bwv");
    if ("refused" in cmd) throw new Error(cmd.refused);
    s.ok(cmd);
    const valve = s.head.elements["shared-bwv"];
    if (valve?.kind !== "part") throw new Error("missing shared valve");

    // Connect an above-rim Level 1 fixture dropping into the basement trunk upstream of that shared valve.
    const L1_FIXTURE: PartTypeDefinition = {
      familyName: "Water closet",
      typeName: "Floor-mounted",
      category: "plumbing_fixture",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      tagFields: [],
      geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 650, 400] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [400, 650] }],
      connectors: [{ id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 50.8, flowDirection: "out" }],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    s.ok({ type: "place_part", partId: "wc-upper", typeId: "wc-upper-t", partType: L1_FIXTURE, levelId: "lvl-1", position: { x: 10 * FT, y: 8 * FT }, offsetMm: 0, mark: "WC-U1" });
    s.ok({
      type: "route_run",
      idPrefix: "upper",
      levelId: "lvl-b",
      domain: "pipe",
      size: SIZE,
      system: { id: "san-1", kind: "sanitary", name: "Sanitary" },
      elevationMm: 300,
      from: { kind: "part", partId: "wc-upper", connectorId: "waste" },
      points: [
        { x: 10 * FT, y: 8 * FT },
        { x: 10 * FT, y: 0 },
      ],
      to: { kind: "run_branch", segmentId: trunk },
    });

    const mh = s.head.elements["mh-1"];
    if (mh?.kind !== "part") throw new Error("missing mh-1");
    const afterValve = asElementId("after-valve");
    const model: ModelState = {
      ...s.head,
      elements: {
        ...s.head.elements,
        [lastSeg.id]: { ...lastSeg, links: { ...lastSeg.links, end: { elementId: valve.id, port: "in" } } },
        [valve.id]: { ...valve, links: { in: { elementId: lastSeg.id, port: "end" }, out: { elementId: afterValve, port: "start" } } },
        [afterValve]: { ...lastSeg, id: afterValve, links: { start: { elementId: valve.id, port: "out" }, end: { elementId: mh.id, port: "inlet" } }, branches: [] },
        [mh.id]: { ...mh, links: { inlet: { elementId: afterValve, port: "end" } } },
      },
    };

    const findings = outfallWalkFindingsAt(model, asElementId("mh-1"));
    expect(findings.some((f) => f.code === "backwater_required")).toBe(false);
    expect(findings).toEqual([
      expect.objectContaining({
        code: "through_backwater_above_rim",
        selectIds: ["upper-s1"],
      }),
    ]);
    expect(lint(model)).toEqual([
      expect.objectContaining({
        rule: "sewer-walk",
        severity: "warning",
        elementIds: ["mh-1", "upper-s1"],
      }),
    ]);
  });

  it("IPC 715.1: evaluates fixture flood-level rim (lavatory rim_height 34 in above sunken floor clears rim; floor drain on same floor needs valve)", () => {
    const s = new DrainageBuilding();
    // Create a shallow sunken floor at -1 ft (-304.8 mm) and a manhole with rim at 0 ft (0 mm) and invert at -6 ft.
    s.ok({ type: "create_level", levelId: "lvl-sunken", name: "Sunken Mechanical", elevationMm: Math.round(-1 * FT) });
    s.ok({
      type: "place_part",
      partId: OUTFALL,
      typeId: "outfall-type",
      partType: TYPE,
      levelId: "lvl-1",
      position: { x: 6500, y: 12000 },
      offsetMm: -1800,
      mark: "OUTFALL",
      values: { sewer_invert: Math.round(-6 * FT), sewer_rim: 0, elevation_confidence: "verified" },
    });

    const LAV_TYPE: PartTypeDefinition = {
      familyName: "Lavatory",
      typeName: "Wall-hung",
      category: "plumbing_fixture",
      typeParams: [],
      typeValues: {},
      instanceParams: [{ name: "rim_height", label: "Rim height", kind: "length", default: 34 * 25.4 }],
      tagFields: [],
      geometry: [
        { kind: "box", center: [0, 0, 800], size: [500, 450, 200] },
        { kind: "cylinder", axis: "z", center: [-50, 0, 650], radius: 25.4, height: 100 },
        { kind: "cylinder", axis: "x", center: [-25, 0, 600], radius: 25.4, height: 50 },
      ],
      symbol: [{ kind: "rect", center: [0, 0], size: [500, 450] }],
      connectors: [{ id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 600], direction: [1, 0, 0], shape: "round", diameter: 50.8, flowDirection: "out" }],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    const FD_TYPE: PartTypeDefinition = {
      familyName: "Floor drain",
      typeName: "2 in",
      category: "plumbing_fixture",
      typeParams: [],
      typeValues: {},
      instanceParams: [{ name: "rim_height", label: "Rim height", kind: "length", default: 0 }],
      tagFields: [],
      geometry: [
        { kind: "box", center: [0, 0, 0], size: [200, 200, 100] },
        { kind: "cylinder", axis: "z", center: [-50, 0, -75], radius: 25.4, height: 50 },
        { kind: "cylinder", axis: "x", center: [-25, 0, -100], radius: 25.4, height: 50 },
      ],
      symbol: [{ kind: "rect", center: [0, 0], size: [200, 200] }],
      connectors: [{ id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, -100], direction: [1, 0, 0], shape: "round", diameter: 50.8, flowDirection: "out" }],
      source: { kind: "builtin", libraryVersion: "test" },
    };

    s.ok({ type: "place_part", partId: "lav-sunken", typeId: "lav-t", partType: LAV_TYPE, levelId: "lvl-sunken", position: { x: 1200, y: 12000 }, offsetMm: 0, mark: "L-S1" });
    s.ok({ type: "place_part", partId: "fd-sunken", typeId: "fd-t", partType: FD_TYPE, levelId: "lvl-sunken", position: { x: 1200, y: 12400 }, offsetMm: 0, mark: "FD-S1" });

    s.ok({
      type: "route_run",
      idPrefix: "lav-br",
      levelId: "lvl-sunken",
      domain: "pipe",
      size: SIZE,
      system: SYSTEM,
      slopeInPerFt: 0.25,
      flow: "with_points",
      from: { kind: "part", partId: "lav-sunken", connectorId: "waste" },
      points: [
        { x: 2500, y: 12000, elevationMm: 600 },
        { x: 2500, y: 12000, elevationMm: -1495 },
      ],
      to: { kind: "part", partId: OUTFALL, connectorId: "a" },
    });
    s.ok({
      type: "route_run",
      idPrefix: "fd-br",
      levelId: "lvl-sunken",
      domain: "pipe",
      size: SIZE,
      system: SYSTEM,
      slopeInPerFt: 0.25,
      flow: "with_points",
      from: { kind: "part", partId: "fd-sunken", connectorId: "waste" },
      points: [
        { x: 2500, y: 12400, elevationMm: -100 },
        { x: 2500, y: 12400, elevationMm: -1495 },
      ],
      to: { kind: "part", partId: OUTFALL, connectorId: "b" },
    });

    const audit = outfallAuditAt(s.head, OUTFALL);
    const lavBranch = audit.branches.find((b) => b.fixtureId === "lav-sunken");
    const fdBranch = audit.branches.find((b) => b.fixtureId === "fd-sunken");
    expect(lavBranch?.floodRimSource).toBe("fixture_rim");
    expect(lavBranch?.floodRimMm).toBeCloseTo(Math.round(-1 * FT) + 34 * 25.4, 1);
    expect(lavBranch?.findings).toEqual([]);
    expect(fdBranch?.floodRimSource).toBe("fixture_rim");
    expect(fdBranch?.floodRimMm).toBeCloseTo(Math.round(-1 * FT), 1);
    expect(fdBranch?.findings).toEqual([expect.objectContaining({ code: "backwater_required" })]);
    expect(audit.findings).toHaveLength(1);
    expect(audit.findings[0]?.code).toBe("backwater_required");
  });

  it("excludes connected vent piping and cleanout / VTR terminals from gravity branch-head checks", () => {
    const s = new SewerSite();
    s.manhole({ invertFt: -15, rimFt: -2 });
    s.drawDrain();
    const trunk = s.segments[0]!;
    s.linkToPart("mh-1");

    // Add a vent branch rising off the sanitary trunk to a VTR, plus a cleanout stub to FCO-1.
    const VTR_TYPE: PartTypeDefinition = {
      familyName: "Vent through roof",
      typeName: "3 in",
      category: "pipe_accessory",
      typeParams: [{ name: "default_connection_type", label: "Connection type", kind: "text" }],
      typeValues: { default_connection_type: "VTR" },
      instanceParams: [],
      tagFields: [],
      geometry: [{ kind: "box", center: [0, 0, 100], size: [150, 150, 200] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [150, 150] }],
      connectors: [{ id: "in", label: "Vent", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 76.2, flowDirection: "in" }],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    const FCO_TYPE: PartTypeDefinition = {
      familyName: "Floor cleanout",
      typeName: "4 in",
      category: "pipe_accessory",
      typeParams: [{ name: "default_connection_type", label: "Connection type", kind: "text" }],
      typeValues: { default_connection_type: "FCO" },
      instanceParams: [],
      tagFields: [],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [150, 150, 200] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [150, 150] }],
      connectors: [{ id: "in", label: "Drain", domain: "pipe", systemKind: "sanitary", position: [0, 0, -100], direction: [0, 0, -1], shape: "round", diameter: 101.6, flowDirection: "in" }],
      source: { kind: "builtin", libraryVersion: "test" },
    };

    s.ok({ type: "place_part", partId: "vtr-test", typeId: "vtr-t", partType: VTR_TYPE, levelId: "lvl-2", position: { x: 10 * FT, y: 0 }, offsetMm: 3000, mark: "VTR-1" });
    s.ok({ type: "place_part", partId: "fco-test", typeId: "fco-t", partType: FCO_TYPE, levelId: "lvl-b", position: { x: 14 * FT, y: 4 * FT }, offsetMm: 1000, mark: "GCO-1" });
    s.ok({
      type: "route_run",
      idPrefix: "co-stub",
      levelId: "lvl-b",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 101.6, material: "pvc", spec: "dwv_sch40" },
      system: { id: "san-1", kind: "sanitary", name: "Sanitary" },
      elevationMm: 300,
      from: { kind: "part", partId: "fco-test", connectorId: "in" },
      points: [
        { x: 14 * FT, y: 4 * FT, elevationMm: 300 },
        { x: 14 * FT, y: 0, elevationMm: 300 },
      ],
      to: { kind: "run_branch", segmentId: trunk },
    });
    s.ok({
      type: "route_run",
      idPrefix: "vent-leg",
      levelId: "lvl-b",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 76.2, material: "pvc", spec: "dwv_sch40" },
      system: { id: "vent-1", kind: "vent", name: "Vent" },
      elevationMm: 300,
      from: { kind: "part", partId: "vtr-test", connectorId: "in" },
      points: [{ x: 10 * FT, y: 0, elevationMm: 300 }],
    });
    // Tie the vent riser directly to the sanitary trunk end (as a wet/stack vent tee does).
    const trunkEl = s.head.elements[trunk];
    const ventEl = s.head.elements["vent-leg-s1"];
    if (trunkEl?.kind !== "run_segment" || ventEl?.kind !== "run_segment") throw new Error("missing trunk/vent");
    const withVent: ModelState = {
      ...s.head,
      elements: {
        ...s.head.elements,
        [trunk]: { ...trunkEl, links: { ...trunkEl.links, start: { elementId: ventEl.id, port: "end" } } },
        [ventEl.id]: { ...ventEl, links: { ...ventEl.links, end: { elementId: trunkEl.id, port: "start" } } },
      },
    };

    const audit = outfallAuditAt(withVent, asElementId("mh-1"));
    // Neither the vent pipe nor the cleanout stub is treated as a drainage fixture branch head.
    expect(audit.branches.some((b) => b.fixtureId === "vtr-test" || b.fixtureId === "fco-test")).toBe(false);
    expect(audit.branches.some((b) => b.headSegmentId.startsWith("vent-leg") || b.headSegmentId.startsWith("co-stub"))).toBe(false);
    expect(audit.findings.every((f) => f.selectIds.every((id) => !id.startsWith("vent-leg") && !id.startsWith("co-stub")))).toBe(true);
  });

  it("bounds graph reads on a comb with one branch at each trunk segment", () => {
    const count = 64;
    const { model, heads } = combDrain(count);
    let reads = 0;
    const elements = new Proxy(model.elements, {
      get(target, key, receiver) {
        reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const findings = outfallWalkFindingsAt({ ...model, elements }, asElementId("mh-1"));
    expect(findings.map((f) => f.fix?.at).sort()).toEqual(heads.sort());
    expect(reads).toBeLessThan(100 * count);
  });

  it("assigns a shared network's head to the same nearest outfall as its individual walk", () => {
    const { model } = combDrain(1);
    const pipe = model.elements["trunk-0"];
    const far = model.elements["mh-1"];
    if (pipe?.kind !== "run_segment" || far?.kind !== "part") throw new Error("missing drain");
    const near = asElementId("mh-2");
    const twoOutfalls = {
      ...model,
      elements: {
        ...model.elements,
        [near]: { ...far, id: near, mark: "MH-2", links: { inlet: { elementId: pipe.id, port: "start" } } },
        [pipe.id]: { ...pipe, links: { ...pipe.links, start: { elementId: near, port: "inlet" } } },
      },
    };
    const walk = outfallWalk(twoOutfalls, asElementId("side-0"));
    expect(walk.outfall?.elementId).toBe(near);
    expect(walk.findings.map((f) => [f.code, f.selectIds])).toEqual([
      ["runs_uphill", [pipe.id]],
      ["backwater_required", ["side-0"]],
    ]);
    expect(outfallWalkFindingsAt(twoOutfalls, near)).toEqual(walk.findings);
    expect(outfallWalkFindingsAt(twoOutfalls, far.id)).toEqual([]);
  });

  it("says a shared downstream uphill pipe once when more than one head reaches it", () => {
    const s = new SewerSite();
    s.manhole({ invertFt: -12, rimFt: -14 });
    s.drawDrain();
    const trunk = s.segments[0];
    const downstream = s.segments[1];
    if (!trunk || !downstream) throw new Error("missing synthetic drain");
    s.ok({
      type: "route_run",
      idPrefix: "side",
      levelId: "lvl-b",
      domain: "pipe",
      size: SIZE,
      system: { id: "san-1", kind: "sanitary", name: "Sanitary" },
      elevationMm: 300,
      points: [
        { x: 10 * FT, y: 10 * FT },
        { x: 10 * FT, y: 0 },
      ],
      to: { kind: "run_branch", segmentId: trunk },
    });
    s.slope([
      [-300, -400],
      [-400, -200],
    ]);
    s.linkToPart("mh-1");
    const uphill = { code: "runs_uphill", selectIds: [downstream] };
    for (const head of [trunk, asElementId("side-s1")]) {
      expect(outfallWalk(s.head, head).findings).toEqual([expect.objectContaining(uphill)]);
    }
    expect(outfallWalkFindingsAt(s.head, asElementId("mh-1"))).toEqual([expect.objectContaining(uphill)]);
    expect(lint(s.head)).toEqual([expect.objectContaining({ elementIds: [downstream, "mh-1"] })]);
  });

  it("distinguishes an unchecked outfall from a clean audit in the calculation and kit", async () => {
    const opts = { plumbingEdition: "2021" };
    const script = defineScript({
      kind: "edits",
      parameters: {},
      reads: { all: true, calc: ["plumbing.outfall_audit"] },
      run(ctx) {
        const calc = ctx.calc({ calc: "plumbing.outfall_audit", inputs: { outfall_id: "MISSING" }, ...opts });
        ctx.report("calc", calc.ok ? calc.run.issues : []);
        ctx.report("missing", plumbing.outfallReport(ctx, "MISSING", opts));
        ctx.report("blank", plumbing.outfallReport(ctx, "", opts));
        ctx.report("spaces", plumbing.outfallReport(ctx, { ...opts, outfall: "   " }));
        ctx.report("mark", plumbing.outfallReport(ctx, "OUTFALL", opts));
        ctx.report("padded", plumbing.outfallReport(ctx, "  outfall  ", opts));
        ctx.report("all", plumbing.outfallReport(ctx, opts));
      },
    });
    const read = async (model: ModelState) => {
      const { output } = await dryRunScript(script, {
        slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "outfall-selection",
      });
      if (output.kind !== "edits") throw new Error("Expected a report");
      return (label: string) => output.report?.find((r) => r.label === label)?.value;
    };
    const site = await read(branches(ORDER, true));
    expect(site("all")).toMatchObject({ ok: true, totalBranches: 2, issues: [] });
    expect(site("missing")).toMatchObject({ ok: false, outfalls: [], issues: [expect.stringContaining("MISSING")] });
    expect(site("calc")).toEqual([expect.objectContaining({ severity: "error", message: expect.stringContaining("MISSING") })]);
    expect(site("blank")).toMatchObject({ ok: false, outfalls: [] });
    expect(site("spaces")).toMatchObject({ ok: false, outfalls: [] });
    expect(site("padded")).toEqual(site("all"));
    expect(site("mark")).toEqual(site("all"));
    const duplicate = branches(ORDER, true);
    const part = duplicate.elements[OUTFALL];
    if (part?.kind !== "part") throw new Error("Missing outlet");
    const other = asElementId("outfall-2");
    const shared = await read({ ...duplicate, elements: { ...duplicate.elements, [other]: { ...part, id: other, links: {} } } });
    expect(shared("mark")).toMatchObject({ ok: false, outfalls: [], issues: [expect.stringMatching(/multiple gravity outfalls/i)] });
    expect(shared("padded")).toEqual(site("padded"));
    const empty = await read(new DrainageBuilding().head);
    expect(empty("all")).toMatchObject({ ok: false, outfalls: [], findingCount: 0, issues: [expect.stringMatching(/no gravity outfall/i)] });
  });

  it("flagship showcase-demo MH-1 passes outfallAuditAt and plumbing.outfallReport cleanly across all 9 fixtures (including reducer-connected lavatories; excluding GCO-1/VTR-1)", async () => {
    const model = createShowcaseDemoModel("showcase-outfall-check");
    const direct = outfallAuditAt(model, asElementId("mh-1"));
    expect(direct.outfall?.label).toBe("MH-1");
    expect(direct.outfall?.invertMm).not.toBeNull();
    expect(direct.outfall?.rimMm).not.toBeNull();
    // 9 fixtures, the main's open head, and the open Level 2 header end where the typical 1BR unit (U-201) ties in.
    expect(direct.branches).toHaveLength(11);
    expect(direct.branches.filter((b) => b.fixtureMark === null).map((b) => b.headSegmentId).sort()).toEqual(["san-main-s1", "san-stack-s4"]);
    const fixtureMarks = direct.branches
      .filter((b) => b.fixtureMark !== null)
      .map((b) => b.fixtureMark)
      .sort();
    expect(fixtureMarks).toEqual(["KS-1", "L-1", "L-2", "L-3", "L-4", "WC-1", "WC-2", "WC-3", "WC-4"]);
    for (const branch of direct.branches.filter((b) => b.fixtureMark !== null)) {
      expect(branch.floodRimSource).toBe("fixture_rim");
    }
    // Cleanout GCO-1 and vent VTR-1 must not appear as drainage fixture heads.
    expect(direct.branches.some((b) => b.fixtureId === "fco-1" || b.fixtureId === "vtr-1")).toBe(false);
    expect(direct.findings).toEqual([]);

    expect(searchReference("outfall").some((h) => h.name === "plumbing.outfallReport")).toBe(true);

    const script = defineScript({
      kind: "edits",
      parameters: {},
      reads: { kinds: ["level", "part", "part_type", "run_segment", "run_fitting", "mep_system"], calc: ["plumbing.outfall_audit"] },
      run(ctx) {
        const report = plumbing.outfallReport(ctx, "MH-1");
        ctx.report("MH-1 audit", {
          ok: report.ok,
          outfalls: report.outfalls.length,
          totalBranches: report.totalBranches,
          findingCount: report.findingCount,
        });
      },
    });
    const run = await dryRunScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "outfall-script-check",
    });
    expect(run.output.kind).toBe("edits");
    if (run.output.kind === "edits") {
      expect((run.output.report ?? []).find((r) => r.label === "MH-1 audit")?.value).toEqual({
        ok: true,
        outfalls: 1,
        totalBranches: direct.branches.length,
        findingCount: 0,
      });
    }
  });

  it("plumbing.placeAccessory({ kind: 'backwater_valve' }) splices a backwater valve inline and clears backwater_required in plumbing.outfallReport", async () => {
    const s = new SewerSite();
    s.manhole({ invertFt: -15, rimFt: -2 });
    s.drawDrain();
    s.linkToPart("mh-1");
    const seg = s.segments[0]!;
    expect(outfallWalkFindingsAt(s.head, asElementId("mh-1")).map((f) => f.code)).toEqual(["backwater_required"]);

    const script = defineScript({
      kind: "edits",
      parameters: {},
      reads: { kinds: ["level", "part", "part_type", "run_segment", "run_fitting", "mep_system"], calc: ["plumbing.outfall_audit"] },
      run(ctx) {
        ctx.note({ publicNote: "Splice inline backwater valve on below-rim basement branch per IPC 715.1." });
        const before = plumbing.outfallReport(ctx, "MH-1", { plumbingEdition: "2021" });
        const valve = plumbing.placeAccessory(ctx, { segment: seg, at: units.ft(10), kind: "backwater_valve", mark: "BWV-1" });
        const after = plumbing.outfallReport(ctx, "MH-1", { plumbingEdition: "2021" });
        ctx.report("BWV splice", {
          beforeFindings: before.findings.map((f) => f.code),
          valveId: valve.id,
          afterOk: after.ok,
          afterFindings: after.findings.map((f) => f.code),
        });
      },
    });
    const run = await dryRunScript(script, {
      slice: sliceModel(s.head, script.manifest.reads),
      values: {},
      scriptHash: "splice-bwv-check",
    });
    expect(run.output.kind).toBe("edits");
    if (run.output.kind === "edits") {
      expect((run.output.report ?? []).find((r) => r.label === "BWV splice")?.value).toEqual({
        beforeFindings: ["backwater_required"],
        valveId: expect.any(String),
        afterOk: true,
        afterFindings: [],
      });
    }
  });

  it("sloped-trunk insertPartOnRun: splices a 4 in backwater valve directly onto showcase-demo's sloped san-main-s1 without moving connected fixtures, and triggers through_backwater_above_rim", async () => {
    const model = createShowcaseDemoModel("showcase-sloped-splice");
    // Verify the live calc block on Sheet P-102 evaluates cleanly with zero formula errors and clean Code Study citation.
    expect(model.elements["calc-outfall-audit"]).toBeDefined();
    const spec = outfallAuditSpec(model, { subjectId: asElementId("mh-1") });
    if ("refused" in spec) throw new Error(spec.refused);
    const evalRes = evaluateCalcSheet(model, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in evalRes) throw new Error(evalRes.refused);
    expect(evalRes.missing).toEqual([]);
    expect(evalRes.values.passes).toBe(1);
    expect(evalRes.values.invert_margin).toBeCloseTo(1.25, 2);
    expect(evalRes.values.rim_margin).toBeCloseTo(2.37, 2);
    expect(spec.citations[0]?.section).toBe("Gravity drainage & backwater — IPC 2021");
    expect(spec.citations[0]?.note).toMatch(/IPC 715\.1 .*below upstream manhole cover; above-rim branches bypass valve/);

    const script = defineScript({
      kind: "edits",
      parameters: {},
      reads: { kinds: ["level", "part", "part_type", "run_segment", "run_fitting", "mep_system", "determination"], calc: ["plumbing.outfall_audit"] },
      run(ctx) {
        ctx.note({ publicNote: "Splice 4 in backwater valve onto sloped 4 in building sewer downstream of all branches and verify above-rim warning." });
        const bwv = plumbing.placeAccessory(ctx, {
          segment: "san-main-s1",
          at: units.ft(26),
          kind: "backwater_valve",
          mark: "BWV-MAIN",
        });
        const after = plumbing.outfallReport(ctx, "MH-1");
        ctx.report("sloped-splice", {
          valveId: bwv.id,
          ok: after.ok,
          totalBranches: after.totalBranches,
          findingCodes: [...new Set(after.findings.map((f) => f.code))],
          findingCount: after.findingCount,
        });
      },
    });
    const run = await dryRunScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "showcase-sloped-splice-check",
    });
    expect(run.output.kind).toBe("edits");
    if (run.output.kind === "edits") {
      const rep = (run.output.report ?? []).find((r) => r.label === "sloped-splice")?.value as {
        valveId: string;
        ok: boolean;
        totalBranches: number;
        findingCodes: string[];
        findingCount: number;
      };
      expect(rep.valveId).toBeTruthy();
      expect(rep.ok).toBe(false);
      expect(rep.totalBranches).toBe(11);
      expect(rep.findingCodes).toEqual(["through_backwater_above_rim"]);
      expect(rep.findingCount).toBeGreaterThanOrEqual(9);
    }
  });
});
