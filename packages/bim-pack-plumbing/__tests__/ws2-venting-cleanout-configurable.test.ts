/**
 * @jest-environment node
 *
 * WS-2 (#206) Close-Out & Configurable Code Rules:
 *  - `cleanout-required-missing` lint rule (IPC 708 + configurable thresholds)
 *  - `wet-vent-sizing` lint rule (IPC 912 + configurable wet-vent DFU map)
 *  - `circuit-vent-check` (IPC 914 + configurable fixture count & relief vent)
 *  - `island-vent-check` (IPC 916 + configurable fixture/return/cleanout rules)
 *  - `stack-vent-check` (IPC 913 + configurable story & DFU limits)
 *  - Water source detection (MTR, WH hot outlet, RPZ) & non-consuming accessory filter (ET, MTR, RPZ, PRV)
 *  - Cleanout overlap deduplication (600 mm clearance)
 */
import { ipcEdition } from "@permitzip/bim-calc";
import {
  asElementId,
  elementsOfKind,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type ParamDef,
  type PartTypeDefinition,
  type RunSize,
} from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding, type RuleDef } from "@permitzip/bim-lint";
import {
  checkCircuitVenting,
  checkIslandVenting,
  checkStackVenting,
  pipeSystemReport,
  plumbingRules,
  proposeCleanouts,
  sizePipeSystem,
  wetVentCheck,
} from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

class TestBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const COPPER = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "copper" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const DCW = { id: "sys-dcw", kind: "domestic_cold_water" as const, name: "Domestic Cold Water" };

const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });
const textParam = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });

function runLint(model: ModelState, rules: readonly RuleDef[] = plumbingRules): Finding[] {
  const e = new LintEngine(rules);
  e.build(model);
  return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } });
}

function fixtureType(familyName: string, dfu: number, wsfu = 0): PartTypeDefinition {
  const connectors: PartTypeDefinition["connectors"] = [
    { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 2 * IN, flowDirection: "out" },
    { id: "v", label: "Vent", domain: "pipe", systemKind: "vent", position: [0, 100, 300], direction: [0, 0, 1], shape: "round", diameter: 2 * IN, flowDirection: "out" },
    ...(wsfu > 0
      ? [{ id: "cw", label: "Cold Water", domain: "pipe" as const, systemKind: "domestic_cold_water" as const, position: [0, 0, 400] as [number, number, number], direction: [0, 0, -1] as [number, number, number], shape: "round" as const, diameter: 0.75 * IN, flowDirection: "in" as const }]
      : []),
  ];
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams: [numParam("dfu", "DFU"), numParam("wsfu_cold", "WSFU Cold")],
    typeValues: { dfu, wsfu_cold: wsfu },
    instanceParams: [],
    tagFields: ["mark"],
    connectors,
    geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function inlineWaterAccessoryType(familyName: string, starterCode: string): PartTypeDefinition {
  return {
    familyName,
    typeName: '2"',
    category: "pipe_accessory",
    typeParams: [textParam("default_connection_type", "Starter Code")],
    typeValues: { default_connection_type: starterCode },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "in", label: "In", domain: "pipe", systemKind: "domestic_cold_water", position: [-150, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 2 * IN, flowDirection: "in" },
      { id: "out", label: "Out", domain: "pipe", systemKind: "domestic_cold_water", position: [150, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 2 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 150, 150] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [300, 150] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function expansionTankType(): PartTypeDefinition {
  return {
    familyName: "Thermal Expansion Tank",
    typeName: "10 gal",
    category: "pipe_accessory",
    typeParams: [textParam("default_connection_type", "Starter Code")],
    typeValues: { default_connection_type: "ET" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "in", label: "Inlet", domain: "pipe", systemKind: "domestic_cold_water", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 0.75 * IN, flowDirection: "in" },
    ],
    geometry: [{ kind: "cylinder", center: [0, 0, 300], radius: 150, height: 600, axis: "z" }],
    symbol: [{ kind: "circle", center: [0, 0], radius: 150 }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

function cleanoutPartType(): PartTypeDefinition {
  return {
    familyName: "Floor Cleanout",
    typeName: '4"',
    category: "pipe_accessory",
    typeParams: [textParam("default_connection_type", "Starter Code")],
    typeValues: { default_connection_type: "FCO" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "in", label: "In", domain: "pipe", systemKind: "sanitary", position: [-120, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 4 * IN, flowDirection: "in" },
      { id: "out", label: "Out", domain: "pipe", systemKind: "sanitary", position: [120, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 4 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "cylinder", center: [0, 0, 0], radius: 80, height: 200, axis: "z" }],
    symbol: [{ kind: "circle", center: [0, 0], radius: 80 }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

describe("WS-2 (#206) close-out: cleanout lint, IPC venting checks, water source/accessories, and configurable rules", () => {
  test("cleanout-required-missing flags stack base, >45° turn, spacing, and building exit — and respects configurable codeRules", () => {
    const b = new TestBuilding();
    // Vertical stack dropping from 12 ft to 0, then horizontal 120 ft, then 90° bend 20 ft
    b.ok({
      type: "route_run",
      idPrefix: "san-main",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      elevationMm: 12 * FT,
      system: SAN,
      points: [
        { x: 0, y: 0, elevationMm: 12 * FT },
        { x: 0, y: 0, elevationMm: 0 },
        { x: 120 * FT, y: 0, elevationMm: 0 },
        { x: 120 * FT, y: 20 * FT, elevationMm: 0 },
      ],
    });

    // The IPC 2021 (the default) asks for no cleanout at the base of a stack (#1303): the other spots stand.
    const findingsIpc2021 = runLint(b.head).filter((f) => f.rule === "cleanout-required-missing");
    expect(findingsIpc2021.some((f) => /base of/i.test(f.message))).toBe(false);
    expect(findingsIpc2021.some((f) => /45°/.test(f.message))).toBe(true);
    expect(findingsIpc2021.some((f) => /100'-0"/.test(f.message))).toBe(true);

    // An IPC 2015 project (708.3.4) asks for the stack's base too.
    b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { codeBasis: "IPC 2015" } } });
    const findingsDefault = runLint(b.head).filter((f) => f.rule === "cleanout-required-missing");
    expect(findingsDefault.length).toBeGreaterThanOrEqual(3);
    expect(findingsDefault.some((f) => /base of/i.test(f.message))).toBe(true);
    expect(findingsDefault.some((f) => /cumulative direction change|45°/i.test(f.message))).toBe(true);
    expect(findingsDefault.some((f) => /100'-0"/.test(f.message))).toBe(true);

    // Configure non-IPC rules (e.g. 200 ft spacing, 135° turns allowed, no stack-base/exit requirements)
    b.ok({
      type: "save_catalog_entry",
      entry: {
        type: "plumbing_settings",
        name: "Project",
        sizingMode: "check",
        codeRules: {
          codeBasis: "Custom Firm Standard",
          cleanouts: {
            maxSpacingFt: 200,
            maxSpacingSmallDrainFt: 200,
            maxDirectionChangeDeg: 135,
            requireAtStackBase: false,
            requireAtBuildingExit: false,
          },
        },
      },
    });
    const findingsRelaxed = runLint(b.head).filter((f) => f.rule === "cleanout-required-missing");
    expect(findingsRelaxed).toHaveLength(0);
  });

  test("proposeCleanouts deduplicates against existing cleanout within 600 mm clearance", () => {
    const b = new TestBuilding();
    b.ok({
      type: "route_run",
      idPrefix: "san-bend",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      elevationMm: 0,
      system: SAN,
      points: [
        { x: 0, y: 0, elevationMm: 0 },
        { x: 40 * FT, y: 0, elevationMm: 0 },
        { x: 40 * FT, y: 25 * FT, elevationMm: 0 },
      ],
    });
    // Place an existing cleanout right near the 90° bend (within 250 mm of the bend!)
    b.ok({
      type: "place_part",
      partId: "fco-existing",
      typeId: "pt-fco",
      partType: cleanoutPartType(),
      levelId: "lvl-1",
      position: { x: 40 * FT - 250, y: 0 },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "FCO-1",
      values: {},
    });

    const bendSeg = elementsOfKind(b.head.elements, "run_segment").find((s) => s.systemId === SAN.id)!;
    const proposed = proposeCleanouts(b.head, { roomIds: [bendSeg.id] });
    expect("refused" in proposed).toBe(false);
    if ("refused" in proposed) return;
    for (const g of proposed.ghosts) {
      const distToExisting = Math.hypot(g.position.x - (40 * FT - 250), g.position.y - 0);
      expect(distToExisting).toBeGreaterThanOrEqual(600);
    }
  });

  test("circuit-vent-check (IPC 914): detects >8 fixtures, undersized vent, and missing relief vent; configurable via codeRules", () => {
    const b = new TestBuilding();
    const wcDef = fixtureType("Water Closet", 3);

    // Vertical stack from upper floor dropping into horizontal battery branch (upper-story drainage -> requires relief vent!)
    b.ok({
      type: "route_run",
      idPrefix: "batt",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      elevationMm: 14 * FT,
      system: SAN,
      points: [
        { x: 44 * FT, y: 0, elevationMm: 14 * FT },
        { x: 44 * FT, y: 0, elevationMm: -1000 },
        { x: 0, y: 0, elevationMm: -1000 },
      ],
    });
    const hostSeg = elementsOfKind(b.head.elements, "run_segment").find(
      (s) => s.systemId === SAN.id && Math.abs(s.end.x - s.start.x) > 10 * FT,
    )!;

    // Connect 9 water closets (> IPC 914.1 max of 8) into the horizontal battery branch
    const wcIds: Array<{ elementId: string; port: string }> = [];
    for (let i = 1; i <= 9; i += 1) {
      const x = i * 4 * FT;
      b.ok({
        type: "place_part",
        partId: `wc-${i}`,
        typeId: "pt-wc",
        ...(i === 1 ? { partType: wcDef } : {}),
        levelId: "lvl-1",
        position: { x, y: 4 * FT },
        offsetMm: 0,
        rotationDeg: 0,
        mark: `WC-${i}`,
        values: {},
      });
      wcIds.push({ elementId: `wc-${i}`, port: "waste" });
    }
    b.ok({ type: "connect_into", from: wcIds, into: hostSeg.id, idPrefix: "cwc" });

    // Place the undersized circuit vent between the first two fixture connections, on the
    // pitched branch. Its starting elevation at x = 44 ft would leave a 121 mm gap here.
    const ventX = 6 * FT;
    const along = (ventX - hostSeg.start.x) / (hostSeg.end.x - hostSeg.start.x);
    const ventZ = hostSeg.start.z + along * (hostSeg.end.z - hostSeg.start.z);
    b.ok({
      type: "route_run",
      idPrefix: "cv-1",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(1.5),
      elevationMm: ventZ,
      system: VENT,
      points: [
        { x: ventX, y: 0, elevationMm: ventZ },
        { x: ventX, y: 0, elevationMm: 10 * FT },
      ],
    });
    // Tag the circuit vent segment label so circuit venting check identifies it explicitly
    const cvSeg = elementsOfKind(b.head.elements, "run_segment").find((s) => s.systemId === VENT.id)!;
    b.head = {
      ...b.head,
      elements: {
        ...b.head.elements,
        [cvSeg.id]: { ...cvSeg, label: "Circuit Vent CV-1" } as unknown as typeof cvSeg,
      },
    };

    const findings = checkCircuitVenting(b.head);
    expect(findings.some((f) => f.code === "circuit_vent_too_many_fixtures")).toBe(true);
    expect(findings.some((f) => f.code === "circuit_vent_undersized")).toBe(true);
    expect(findings.some((f) => f.code === "circuit_vent_relief_missing")).toBe(true);

    const lintFindings = runLint(b.head).filter((f) => f.rule === "circuit-vent-check");
    expect(lintFindings.length).toBeGreaterThanOrEqual(2);

    // A second pipe on the side of the drain cannot satisfy the relief requirement.
    // A takeoff at the same station on the top of the drain can.
    for (const top of [false, true]) {
      const trial = new TestBuilding();
      trial.head = b.head;
      const x = 10 * FT;
      const elevationMm = hostSeg.start.z + ((x - hostSeg.start.x) / (hostSeg.end.x - hostSeg.start.x)) * (hostSeg.end.z - hostSeg.start.z);
      trial.ok({
        type: "route_run", idPrefix: "relief", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT,
        elevationMm: top ? 6 * FT : elevationMm,
        from: { kind: "run_branch", segmentId: hostSeg.id, ...(top ? { face: "top" as const } : {}) },
        points: top ? [{ x, y: 0 }] : [{ x, y: 0 }, { x, y: -2 * FT }],
      });
      const codes = checkCircuitVenting(trial.head).map((f) => f.code);
      expect(codes.includes("circuit_vent_relief_missing")).toBe(!top);
      expect(codes).toContain("circuit_vent_undersized");
    }

    // Relax via configurable code rules (max 10 fixtures, 1.5" min, no relief vent required)
    b.ok({
      type: "save_catalog_entry",
      entry: {
        type: "plumbing_settings",
        name: "Project",
        sizingMode: "check",
        codeRules: {
          codeBasis: "Local Amendment",
          venting: {
            circuitVentMaxFixtures: 10,
            circuitVentMinSizeIn: 1.5,
            circuitVentRequireReliefVent: false,
          },
        },
      },
    });
    const afterRelax = checkCircuitVenting(b.head);
    expect(afterRelax.some((f) => f.code === "circuit_vent_too_many_fixtures")).toBe(false);
    expect(afterRelax.some((f) => f.code === "circuit_vent_relief_missing")).toBe(false);
  });

  test("island-vent-check (IPC 916): flags WC on island vent, missing return vent, and missing cleanout — passes when compliant", () => {
    const b = new TestBuilding();
    b.ok({
      type: "place_part",
      partId: "wc-island",
      typeId: "pt-wc",
      partType: fixtureType("Water Closet", 3),
      levelId: "lvl-1",
      position: { x: 10 * FT, y: 10 * FT },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "WC-ISL",
      values: {},
    });
    b.ok({
      type: "route_run",
      idPrefix: "isl-d",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: -2 * FT,
      system: SAN,
      from: { kind: "part", partId: "wc-island", connectorId: "waste" },
      points: [{ x: 16 * FT, y: 10 * FT }],
    });
    b.ok({
      type: "route_run",
      idPrefix: "isl-v",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: 2.5 * FT,
      system: VENT,
      from: { kind: "part", partId: "wc-island", connectorId: "v" },
      points: [{ x: 12 * FT, y: 10 * FT + 100 }],
    });
    for (const vs of elementsOfKind(b.head.elements, "run_segment").filter((s) => s.systemId === VENT.id)) {
      b.head = { ...b.head, elements: { ...b.head.elements, [vs.id]: { ...vs, label: "Island Loop Vent" } as unknown as typeof vs } };
    }

    const bad = checkIslandVenting(b.head);
    expect(bad.some((f) => f.code === "island_vent_prohibited_fixture")).toBe(true);
    expect(bad.some((f) => f.code === "island_vent_return_missing")).toBe(true);
    expect(bad.some((f) => f.code === "island_vent_cleanout_missing")).toBe(true);
    expect(runLint(b.head).some((f) => f.rule === "island-vent-check")).toBe(true);

    // Compliant island sink loop vent: sink + vertical loop + return/foot vent + cleanout
    const g = new TestBuilding();
    g.ok({
      type: "place_part",
      partId: "ks-1",
      typeId: "pt-ks",
      partType: fixtureType("Kitchen Island Sink", 2),
      levelId: "lvl-1",
      position: { x: 10 * FT, y: 10 * FT },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "KS-1",
      values: {},
    });
    g.ok({
      type: "route_run",
      idPrefix: "g-d",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: -2 * FT,
      system: SAN,
      from: { kind: "part", partId: "ks-1", connectorId: "waste" },
      points: [{ x: 16 * FT, y: 10 * FT }],
    });
    g.ok({
      type: "route_run",
      idPrefix: "g-loop",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: 3.5 * FT,
      system: VENT,
      from: { kind: "part", partId: "ks-1", connectorId: "v" },
      points: [
        { x: 14 * FT, y: 10 * FT + 100, elevationMm: 3.5 * FT },
        { x: 14 * FT, y: 10 * FT + 100, elevationMm: -2 * FT },
        { x: 22 * FT, y: 10 * FT + 100, elevationMm: -2 * FT },
      ],
    });
    for (const vs of elementsOfKind(g.head.elements, "run_segment").filter((s) => s.systemId === VENT.id)) {
      g.head = { ...g.head, elements: { ...g.head.elements, [vs.id]: { ...vs, label: "Island Loop Vent" } as unknown as typeof vs } };
    }
    g.ok({
      type: "place_part",
      partId: "co-isl",
      typeId: "pt-fco",
      partType: cleanoutPartType(),
      levelId: "lvl-1",
      position: { x: 14 * FT, y: 10 * FT },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "CO-ISL",
      values: {},
    });

    expect(checkIslandVenting(g.head)).toHaveLength(0);
  });

  test("stack-vent-check (IPC 913): detects reduced stack vent diameter and multi-story stack venting; configurable via codeRules", () => {
    const b = new TestBuilding();
    const lavDef = fixtureType("Lavatory", 1);

    // Vertical stack spanning 2 stories: L2 drain header -> vertical 4" stack -> L1 drain header,
    // with a narrowed 2" vent extension rising from the top of the 4" stack (10 ft -> 20 ft).
    b.ok({
      type: "route_run",
      idPrefix: "stack",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      elevationMm: 10 * FT,
      flow: "with_points",
      system: SAN,
      points: [
        { x: 10 * FT, y: 0, elevationMm: 10 * FT },
        { x: 0, y: 0, elevationMm: 10 * FT },
        { x: 0, y: 0, elevationMm: -2 * FT },
        { x: 10 * FT, y: 0, elevationMm: -2 * FT },
      ],
    });
    const stackSeg = elementsOfKind(b.head.elements, "run_segment").find(
      (s) => s.systemId === SAN.id && Math.abs(s.end.z - s.start.z) > 6 * FT,
    )!;
    const l2DrainSeg = elementsOfKind(b.head.elements, "run_segment").find(
      (s) => s.systemId === SAN.id && Math.abs(s.end.x - s.start.x) > 5 * FT && s.start.z > 5 * FT,
    )!;
    b.head = { ...b.head, elements: { ...b.head.elements, [stackSeg.id]: { ...stackSeg, label: "Stack Vent S-1" } as unknown as typeof stackSeg } };

    // Narrowed 2" vent extension rising from the top of the 4" stack (10 ft -> 20 ft)
    b.ok({
      type: "route_run",
      idPrefix: "sv-ext",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: 10 * FT,
      system: VENT,
      points: [
        { x: 0, y: 0 },
        { x: 0, y: 0, elevationMm: 20 * FT },
      ],
    });
    for (const vs of elementsOfKind(b.head.elements, "run_segment").filter((s) => s.systemId === VENT.id)) {
      b.head = { ...b.head, elements: { ...b.head.elements, [vs.id]: { ...vs, label: "Stack Vent Extension" } as unknown as typeof vs } };
    }

    // Fixtures on lvl-1 and lvl-2 draining through the stack without individual vents: LAV-2 into the L2 header at
    // the stack's top, LAV-1 into the stack itself above its foot. A fixture joining the L1 drain past the foot does
    // not drain through the stack and does not count toward its stories (#1147).
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: lavDef, levelId: "lvl-1", position: { x: 5 * FT, y: 4 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "LAV-1", values: {} });
    b.ok({ type: "place_part", partId: "lav-2", typeId: "pt-lav", levelId: "lvl-2", position: { x: 5 * FT, y: 4 * FT }, offsetMm: 0, rotationDeg: 0, mark: "LAV-2", values: {} });
    b.ok({
      type: "route_run",
      idPrefix: "br-1",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: 1 * FT,
      system: SAN,
      from: { kind: "part", partId: "lav-1", connectorId: "waste" },
      points: [{ x: 5 * FT, y: 0, elevationMm: 1 * FT }, { x: 0, y: 0, elevationMm: 1 * FT }],
      to: { kind: "run_branch", segmentId: stackSeg.id },
    });
    b.ok({
      type: "route_run",
      idPrefix: "br-2",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: l2DrainSeg.start.z,
      system: SAN,
      from: { kind: "part", partId: "lav-2", connectorId: "waste" },
      points: [{ x: 5 * FT, y: 0, elevationMm: l2DrainSeg.start.z }],
      to: { kind: "run_branch", segmentId: l2DrainSeg.id },
    });

    const findings = checkStackVenting(b.head);
    expect(findings.some((f) => f.code === "stack_vent_undersized")).toBe(true);
    // IPC 913 sets no story limit on a waste stack vent: two stories give no story finding by default.
    expect(findings.some((f) => f.code === "stack_vent_too_many_stories")).toBe(false);
    expect(runLint(b.head).some((f) => f.rule === "stack-vent-check")).toBe(true);

    // A firm or jurisdiction story limit of 1, set in the project's code rules, flags the two stories.
    b.ok({
      type: "save_catalog_entry",
      entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { venting: { stackVentMaxStories: 1 } } },
    });
    expect(checkStackVenting(b.head).some((f) => f.code === "stack_vent_too_many_stories")).toBe(true);
    const stories = checkStackVenting(b.head).find((f) => f.code === "stack_vent_too_many_stories")!;
    expect(stories.cite).toContain("venting.stackVentMaxStories");
    expect(stories.message).not.toMatch(/IPC/);
    const diameter = findings.find((f) => f.code === "stack_vent_undersized")!;
    expect(diameter.message.match(/913\.3/g)).toHaveLength(1);
    expect(diameter.cite).toContain("IPC 913.3");

    // Allow 2 stories via configurable code rules
    b.ok({
      type: "save_catalog_entry",
      entry: {
        type: "plumbing_settings",
        name: "Project",
        sizingMode: "check",
        codeRules: {
          venting: { stackVentMaxStories: 2 },
        },
      },
    });
    expect(checkStackVenting(b.head).some((f) => f.code === "stack_vent_too_many_stories")).toBe(false);
  });

  test("Water meter (MTR-1) recognized as water source and ET-1 / MTR-1 / RPZ-1 excluded from missing-WSFU warnings + configurable velocity caps", () => {
    const b = new TestBuilding();

    b.ok({ type: "place_part", partId: "mtr-1", typeId: "pt-mtr", partType: inlineWaterAccessoryType("Water Meter", "MTR"), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "MTR-1", values: {} });
    b.ok({ type: "place_part", partId: "rpz-1", typeId: "pt-rpz", partType: inlineWaterAccessoryType("RPZ Backflow Preventer", "RPZ"), levelId: "lvl-1", position: { x: 10 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "RPZ-1", values: {} });
    b.ok({ type: "place_part", partId: "et-1", typeId: "pt-et", partType: expansionTankType(), levelId: "lvl-1", position: { x: 15 * FT, y: 5 * FT }, offsetMm: 2 * FT, rotationDeg: 0, mark: "ET-1", values: {} });
    b.ok({ type: "place_part", partId: "wc-1", typeId: "pt-wc", partType: fixtureType("Water Closet", 3, 10), levelId: "lvl-1", position: { x: 25 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "WC-1", values: {} });

    // Street -> MTR-1 -> RPZ-1 -> WC-1, plus branch to ET-1
    b.ok({
      type: "route_run",
      idPrefix: "p-in",
      levelId: "lvl-1",
      domain: "pipe",
      size: COPPER(2),
      system: DCW,
      points: [{ x: -5 * FT, y: 0, elevationMm: 0 }],
      to: { kind: "part", partId: "mtr-1", connectorId: "in" },
    });
    b.ok({
      type: "route_run",
      idPrefix: "p-1",
      levelId: "lvl-1",
      domain: "pipe",
      size: COPPER(1),
      system: DCW,
      from: { kind: "part", partId: "mtr-1", connectorId: "out" },
      points: [],
      to: { kind: "part", partId: "rpz-1", connectorId: "in" },
    });
    b.ok({
      type: "route_run",
      idPrefix: "p-2",
      levelId: "lvl-1",
      domain: "pipe",
      size: COPPER(1),
      system: DCW,
      from: { kind: "part", partId: "rpz-1", connectorId: "out" },
      points: [{ x: 25 * FT, y: 0, elevationMm: 0 }],
      to: { kind: "part", partId: "wc-1", connectorId: "cw" },
    });
    const mainSeg = elementsOfKind(b.head.elements, "run_segment").find((s) => s.id.startsWith("p-2"))!;
    b.ok({
      type: "route_run",
      idPrefix: "p-et",
      levelId: "lvl-1",
      domain: "pipe",
      size: COPPER(0.75),
      elevationMm: 0,
      system: DCW,
      from: { kind: "run_branch", segmentId: mainSeg.id },
      points: [
        { x: 15 * FT, y: 0 },
        { x: 15 * FT, y: 5 * FT },
      ],
      to: { kind: "part", partId: "et-1", connectorId: "in" },
    });

    const hyd = pipeSystemReport(b.head, asElementId(DCW.id));
    expect(hyd).not.toBeNull();
    if (!hyd) return;
    expect(hyd.warnings.some((w) => /No water source is connected/i.test(w.message))).toBe(false);
    expect(hyd.warnings.some((w) => /MTR-1.*no water supply fixture units/i.test(w.message))).toBe(false);
    expect(hyd.warnings.some((w) => /RPZ-1.*no water supply fixture units/i.test(w.message))).toBe(false);
    expect(hyd.warnings.some((w) => /ET-1.*no water supply fixture units/i.test(w.message))).toBe(false);
    expect(hyd.kind === "water" ? hyd.totalFixtureUnits : 0).toBeGreaterThan(0);

    // Configurable maxColdVelocityFps in plumbing_settings takes effect in sizePipeSystem
    b.ok({
      type: "set_system_design",
      systemId: DCW.id,
      design: { pipe: { supplyPressurePsi: 65, minFixturePressurePsi: 25, demandCurve: "ashrae_a" } },
    });
    b.ok({
      type: "save_catalog_entry",
      entry: {
        type: "plumbing_settings",
        name: "Project",
        sizingMode: "check",
        demandCurve: "ashrae_a",
        codeRules: {
          codeBasis: "Low-Velocity Firm Standard",
          water: { maxColdVelocityFps: 3 },
        },
      },
    });
    const sized = sizePipeSystem(b.head, asElementId(DCW.id), ipcEdition("2021"));
    expect(sized.ok).toBe(true);
    if (sized.ok) {
      expect(sized.sizing.maxVelocityFps).toBe(3);
      if (sized.sizing.proposals.length === 0) throw new Error(`No proposals: ${JSON.stringify(sized.sizing.findings)}`);
      const p2Proposals = sized.sizing.proposals.filter((p) => p.segmentId.startsWith("p-2"));
      expect(p2Proposals.length).toBeGreaterThan(0);
      expect(p2Proposals.every((p) => p.proposedIn >= 1)).toBe(true);
    }
  });

  test("wet-vent-sizing respects configurable wetVentMaxDfuBySizeIn in plumbing_settings", () => {
    const b = new TestBuilding();
    // 2" level vent carrying 2 DFU -> passes IPC 912.3 (max 4 DFU), fails when project overrides 2" max to 1 DFU
    b.ok({
      type: "route_run",
      idPrefix: "wv",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: 2 * FT,
      system: VENT,
      points: [
        { x: 0, y: 0 },
        { x: 10 * FT, y: 0 },
      ],
    });
    const wvSeg = elementsOfKind(b.head.elements, "run_segment").find((s) => s.systemId === VENT.id)!;
    b.ok({
      type: "create_load",
      loads: [{ id: "lav-wv", anchor: { kind: "run_end", hostId: wvSeg.id, port: "start" }, values: { dfu: 2 }, mark: "LAV-1" }],
    });
    // Under IPC 2021 default (2" allows 4 DFU), 2 DFU passes!
    expect(wetVentCheck(b.head, wvSeg.id)).toBeNull();
    // Override 2" wet vent limit down to 1 DFU -> 2 DFU is now flagged by wetVentCheck AND wet-vent-sizing lint rule!
    b.ok({
      type: "save_catalog_entry",
      entry: {
        type: "plumbing_settings",
        name: "Project",
        sizingMode: "check",
        codeRules: {
          venting: { wetVentMaxDfuBySizeIn: { "2": 1 } },
        },
      },
    });
    const res = wetVentCheck(b.head, wvSeg.id);
    expect(res?.kind).toBe("too_small");
    expect(runLint(b.head).some((f) => f.rule === "wet-vent-sizing")).toBe(true);
  });
});
