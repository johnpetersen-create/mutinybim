/**
 * @jest-environment node
 *
 * Cross-trade feasibility and inherited edit-lock acceptance suite (#886):
 * 1. A duct clearing solids but entering an electrical panelboard's NEC 110.26
 *    working space fails at the checkpoint naming BOTH element IDs.
 * 2. A disconnected supply register can be moved and rerouted cleanly within an
 *    edit sequence (transient disconnection allowed mid-sequence, passes once
 *    reconnected at the checkpoint; fails if left disconnected).
 * 3. Missing/unread linked models and partial slices produce explicit `unknown`
 *    evidence (never silently passing).
 * 4. Pre-existing baseline clashes and authorized human exceptions remain
 *    traceable; indirect writes to locked instances are refused with lock
 *    provenance.
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type AuthorRef,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { electricalStarterTypes } from "@permitzip/bim-pack-electrical";
import { evaluateCheckpointFeasibility, runCheckpointSequence } from "../src";

const FT = 304.8;
const IN = 25.4;
const PAT: AuthorRef = { provider: "host", subject: "user-pat", kind: "person", displayName: "Pat" };
const BOT: AuthorRef = { provider: "host", subject: "agent-bot", kind: "agent", displayName: "Bot" };

const panelTypes = electricalStarterTypes("1.0.0");
const PANEL_TYPE_ID = "builtin:panelboard-225-mcb@3";
const PANEL_DEF = (() => {
  const found = panelTypes.find((t) => t.id === PANEL_TYPE_ID);
  if (!found) throw new Error(`Missing built-in ${PANEL_TYPE_ID}`);
  return found.definition;
})();

const REGISTER_TYPE_ID = "test:supply-register@1";
const REGISTER_DEF = {
  familyName: "Supply Register",
  typeName: "8 in. neck",
  category: "air_terminal",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    {
      id: "neck",
      label: "Neck",
      domain: "duct",
      systemKind: "supply_air",
      position: [0, 0, 6 * IN],
      direction: [0, 0, 1],
      shape: "round",
      diameter: 8 * IN,
      flow: 150,
    },
  ],
  geometry: [{ kind: "box", center: [0, 0, 3 * IN], size: [12 * IN, 12 * IN, 6 * IN] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [12 * IN, 12 * IN] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
} as unknown as PartTypeDefinition;

const exec = (model: ModelState, command: Command) =>
  withUpgradePolicy(() => true, () => executeCommand(model, command, { actor: { id: "pat", name: "Pat", kind: "human" }, at: "2026-12-30T00:00:00.000Z" }));

const must = (model: ModelState, command: Command): ModelState => {
  const r = exec(model, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
};

/** Coordinated MEP model with an electrical panelboard (with NEC 110.26 working space), a supply main and a connected register. */
function coordinationFixture(): ModelState {
  let m: ModelState = { modelId: "coord-886", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = must(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = must(m, {
    type: "create_element",
    kind: "wall",
    elementId: "wall-elec",
    levelId: "L1",
    placement: { kind: "line", start: { x: 10 * FT, y: 20 * FT }, end: { x: 30 * FT, y: 20 * FT } },
    size: { thicknessMm: 150 },
  } as Command);
  // Panel LP-1 mounted on the north face (+Y) of wall-elec at x=20 ft, y=20 ft; NEC 110.26 working space extends 36 in. in +Y, floor to 78 in.
  m = must(m, {
    type: "place_part",
    partId: "lp-1",
    typeId: PANEL_TYPE_ID,
    partType: PANEL_DEF,
    levelId: "L1",
    position: { x: 20 * FT, y: 20 * FT },
    offsetMm: Math.round(48 * IN),
    rotationDeg: 0,
    host: { kind: "wall_face", elementId: "wall-elec", stationMm: Math.round(10 * FT), side: 1 },
    mark: "LP-1",
  });
  // Supply main running at y=5 ft, z=10 ft (well away from LP-1, with 1'-6" drop above SD-1's neck)
  m = must(m, {
    type: "route_run",
    idPrefix: "sa-main",
    levelId: "L1",
    domain: "duct",
    size: { shape: "rect", width: 14 * IN, height: 10 * IN },
    elevationMm: Math.round(10 * FT),
    system: { id: "sys-sa", name: "Supply Air", kind: "supply_air" },
    points: [{ x: 0, y: 5 * FT }, { x: 30 * FT, y: 5 * FT }],
    capEnd: true,
  });
  // Supply register SD-1 at (12 ft, 10 ft, z=8 ft) connected via a branch from sa-main-s1
  m = must(m, {
    type: "place_part",
    partId: "sd-1",
    typeId: REGISTER_TYPE_ID,
    partType: REGISTER_DEF,
    levelId: "L1",
    position: { x: 12 * FT, y: 10 * FT },
    offsetMm: Math.round(8 * FT),
    rotationDeg: 0,
    mark: "SD-1",
  });
  m = must(m, {
    type: "route_run",
    idPrefix: "sa-br1",
    levelId: "L1",
    domain: "duct",
    size: { shape: "round", diameter: 8 * IN },
    elevationMm: Math.round(10 * FT),
    system: { id: "sys-sa", name: "Supply Air", kind: "supply_air" },
    points: [{ x: 12 * FT, y: 5 * FT }, { x: 12 * FT, y: 10 * FT }],
    from: { kind: "run_branch", segmentId: "sa-main-s1" },
    to: { kind: "part", partId: "sd-1", connectorId: "neck" },
  });
  return m;
}

describe("cross-trade feasibility rules and inherited edit locks (#886)", () => {
  test("a duct clearing solids but entering an electrical panel working space fails citing BOTH IDs", () => {
    const baseline = coordinationFixture();
    const policy = {
      scopeId: "duct-coord",
      editLocks: {
        scopeId: "duct-coord",
        locks: [{ id: "lock-panel", selector: { elementIds: ["lp-1"] }, reason: "Existing electrical panel" }],
      },
      requiredChecks: ["clearance-intrusion", "clash-hard"],
    };

    // Route a duct in front of LP-1 at y=22 ft, z=5 ft: clears LP-1's solid cabinet (which sits at y=20..20.7 ft)
    // and clears wall-elec, but passes directly through LP-1's 36 in. deep NEC 110.26 working space (floor to 6'-6").
    const res = runCheckpointSequence(
      baseline,
      [
        {
          type: "route_run",
          idPrefix: "sa-intruder",
          levelId: "L1",
          domain: "duct",
          size: { shape: "rect", width: 12 * IN, height: 8 * IN },
          elevationMm: Math.round(5 * FT),
          system: { id: "sys-sa", name: "Supply Air", kind: "supply_air" },
          points: [{ x: 16 * FT, y: 22 * FT }, { x: 24 * FT, y: 22 * FT }],
          capEnd: true,
        },
      ],
      policy,
      { includeConnectivity: false },
    );

    expect(res.verdict).toBe("fail");
    // No hard solid clash with LP-1 — purely the reserved working-space violation!
    expect(res.findings.introduced.filter((f) => f.rule === "clash-hard")).toEqual([]);
    const clearance = res.findings.introduced.find((f) => f.rule === "clearance-intrusion");
    expect(clearance).toBeDefined();
    expect(clearance?.elementIds).toEqual(expect.arrayContaining(["lp-1", "sa-intruder-s1"]));
    expect(clearance?.blocking).toBe(true);
    expect(res.impact.clearanceZoneOwnerIds).toContain("lp-1");

    // Routing the same duct clear of the working space (y=26 ft, z=9 ft) passes!
    const clearRes = runCheckpointSequence(
      baseline,
      [
        {
          type: "route_run",
          idPrefix: "sa-clear",
          levelId: "L1",
          domain: "duct",
          size: { shape: "rect", width: 12 * IN, height: 8 * IN },
          elevationMm: Math.round(9 * FT),
          system: { id: "sys-sa", name: "Supply Air", kind: "supply_air" },
          points: [{ x: 16 * FT, y: 26 * FT }, { x: 24 * FT, y: 26 * FT }],
          capEnd: true,
        },
      ],
      policy,
      { includeConnectivity: false },
    );
    expect(clearRes.verdict).toBe("pass");
    expect(clearRes.findings.introduced.filter((f) => f.blocking)).toEqual([]);
  });

  test("a disconnected register can be moved and rerouted cleanly within an edit sequence", () => {
    const baseline = coordinationFixture();
    const oldBranchIds = Object.values(baseline.elements)
      .filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("sa-br1"))
      .map((s) => s.id);
    const oldBranchFittings = Object.values(baseline.elements)
      .filter((e) => e.kind === "run_fitting" && e.id.startsWith("sa-br1"))
      .map((f) => f.id);
    const mainSeg = Object.values(baseline.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("sa-main"));
    expect(mainSeg).toBeDefined();

    const policy = {
      scopeId: "room-reroute",
      parent: {
        scopeId: "building-study",
        editLocks: {
          scopeId: "building-study",
          locks: [{ id: "lock-panel", selector: { elementIds: ["lp-1"] }, reason: "Protected panel" }],
        },
        requiredChecks: ["clearance-intrusion", "clash-hard", "connector-open-end"],
      },
    };

    // Step 0: Delete old branch (register sd-1 is now transiently disconnected!)
    // Step 1: Move register sd-1 to (18 ft, 12 ft)
    // Step 2: Reroute a new branch from sa-main to sd-1's neck
    const rerouteCommands: Command[] = [
      { type: "delete_elements", ids: [...oldBranchIds, ...oldBranchFittings], policy: "disconnect" },
      { type: "move_elements", ids: ["sd-1"], delta: { x: 6 * FT, y: 2 * FT } },
      {
        type: "route_run",
        idPrefix: "sa-br2",
        levelId: "L1",
        domain: "duct",
        size: { shape: "round", diameter: 8 * IN },
        elevationMm: Math.round(10 * FT),
        system: { id: "sys-sa", name: "Supply Air", kind: "supply_air" },
        points: [{ x: 18 * FT, y: 5 * FT }, { x: 18 * FT, y: 12 * FT }],
        from: { kind: "run_branch", segmentId: mainSeg!.id },
        to: { kind: "part", partId: "sd-1", connectorId: "neck" },
      },
    ];

    const rerouted = runCheckpointSequence(baseline, rerouteCommands, policy, {
      intermediateCheckpoints: [0],
    });
    expect(rerouted.failedAtStep).toBeNull();
    expect(rerouted.stepsExecuted).toBe(3);
    // Mid-sequence checkpoint after step 0 observes the transient disconnection on sd-1.
    expect(rerouted.intermediateReports[0]?.verdict).toBe("fail");
    expect(
      rerouted.intermediateReports[0]?.findings.introduced.some(
        (f) => f.rule === "connector-open-end" && f.elementIds.includes("sd-1"),
      ),
    ).toBe(true);
    // Final checkpoint after reconnection passes cleanly!
    expect(rerouted.verdict).toBe("pass");
    expect(rerouted.findings.introduced.filter((f) => f.blocking)).toEqual([]);

    // Stopping BEFORE reconnecting fails the checkpoint with connector-open-end on sd-1.
    const leftDisconnected = runCheckpointSequence(baseline, rerouteCommands.slice(0, 2), policy);
    expect(leftDisconnected.verdict).toBe("fail");
    expect(
      leftDisconnected.findings.introduced.some(
        (f) => f.rule === "connector-open-end" && f.elementIds.includes("sd-1"),
      ),
    ).toBe(true);
  });

  test("indirect write to a protected panel (editing its host wall or shared type) is refused with inherited provenance", () => {
    const baseline = coordinationFixture();
    const childPolicy = {
      scopeId: "child-reroute",
      parent: {
        scopeId: "parent-study",
        editLocks: {
          scopeId: "parent-study",
          locks: [{ id: "lock-panel", selector: { elementIds: ["lp-1"] }, reason: "Existing electrical panel" }],
        },
        requiredChecks: ["clearance-intrusion", "clash-hard"],
      },
    };

    // Indirect write 1: editing LP-1's shared part_type mutates LP-1 indirectly
    const typeEdit = runCheckpointSequence(
      baseline,
      [{ type: "set_parameters", id: PANEL_TYPE_ID, scope: "type", values: { aic_rating: 65000 } }],
      childPolicy,
    );
    expect(typeEdit.verdict).toBe("fail");
    expect(typeEdit.failedAtStep).toBe(0);
    expect(typeEdit.lockCheck.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          protectedElementId: "lp-1",
          triggerElementId: PANEL_TYPE_ID,
          writeKind: "indirect",
          via: "part_type",
          scopeId: "parent-study",
          inherited: true,
        }),
      ]),
    );

    // Indirect write 2: deleting wall-elec hosting LP-1 mutates LP-1 indirectly
    const wallDelete = runCheckpointSequence(
      baseline,
      [{ type: "delete_elements", ids: ["wall-elec"], policy: "disconnect" }],
      childPolicy,
    );
    expect(wallDelete.verdict).toBe("fail");
    expect(wallDelete.failedAtStep).toBe(0);
    expect(wallDelete.lockCheck.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          protectedElementId: "lp-1",
          triggerElementId: "wall-elec",
          writeKind: "indirect",
          via: "host",
          scopeId: "parent-study",
          inherited: true,
        }),
      ]),
    );
  });

  test("missing links and partial slices produce explicit unknown evidence; baseline clashes and authorized exceptions remain traceable", () => {
    // Add a pre-existing baseline clash (beam crossing sa-main far from our edit area)
    let baseline = coordinationFixture();
    baseline = must(baseline, {
      type: "create_element",
      kind: "beam",
      elementId: "beam-baseline",
      levelId: "L1",
      placement: { kind: "line", start: { x: 25 * FT, y: 0 }, end: { x: 25 * FT, y: 10 * FT } },
      baseOffsetMm: Math.round(10.5 * FT),
      size: { widthMm: 200, depthMm: 450 },
    } as Command);

    const policy = {
      scopeId: "coord-check",
      requiredChecks: ["clearance-intrusion", "clash-hard"],
      requireLinksReadable: true,
      requireCompleteSlice: true,
    };

    // Candidate adds a clean duct clear of everything, plus checks whole scope so the baseline clash is evaluated.
    const candidate = must(baseline, {
      type: "route_run",
      idPrefix: "sa-clean",
      levelId: "L1",
      domain: "duct",
      size: { shape: "rect", width: 12 * IN, height: 8 * IN },
      elevationMm: Math.round(9 * FT),
      system: { id: "sys-sa", name: "Supply Air", kind: "supply_air" },
      points: [{ x: 16 * FT, y: 26 * FT }, { x: 24 * FT, y: 26 * FT }],
      capEnd: true,
    });

    // 1. Clean evaluation: passes while keeping the pre-existing baseline clash traceable!
    const withBaseline = evaluateCheckpointFeasibility({
      baseline,
      candidate,
      policy,
      scope: "all",
      includeConnectivity: false,
    });
    expect(withBaseline.verdict).toBe("pass");
    expect(withBaseline.findings.baseline.some((f) => f.rule === "clash-hard" && f.elementIds.includes("beam-baseline"))).toBe(true);

    // 2. Missing linked model produces explicit `unknown` (never `pass`)!
    const missingLink = evaluateCheckpointFeasibility({
      baseline,
      candidate,
      policy,
      linkedUnread: ["Arch_Linked.ifc"],
      linkedGap: "not_read",
      scope: "all",
      includeConnectivity: false,
    });
    expect(missingLink.verdict).toBe("unknown");
    expect(missingLink.unknowns).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "missing_link", subject: "Arch_Linked.ifc" })]),
    );
    expect(missingLink.findings.baseline.some((f) => f.elementIds.includes("beam-baseline"))).toBe(true);

    // 3. Partial model slice produces explicit `unknown`!
    const partial = evaluateCheckpointFeasibility({
      baseline,
      candidate,
      policy,
      partialSlice: true,
      includeConnectivity: false,
    });
    expect(partial.verdict).toBe("unknown");
    expect(partial.unknowns).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "incomplete_slice" })]),
    );

    // 4. Duct entering LP-1 working space with a person-authorized exception remains traceable and passes;
    //    the same exception from an agent is rejected and fails!
    const intruding = must(baseline, {
      type: "route_run",
      idPrefix: "sa-exc",
      levelId: "L1",
      domain: "duct",
      size: { shape: "rect", width: 12 * IN, height: 8 * IN },
      elevationMm: Math.round(5 * FT),
      system: { id: "sys-sa", name: "Supply Air", kind: "supply_air" },
      points: [{ x: 16 * FT, y: 22 * FT }, { x: 24 * FT, y: 22 * FT }],
      capEnd: true,
    });

    const agentExc = evaluateCheckpointFeasibility({
      baseline,
      candidate: intruding,
      policy: {
        ...policy,
        exceptions: [{
          id: "ex-bot",
          rule: "clearance-intrusion",
          elementIds: ["lp-1", "sa-exc-s1"],
          reason: "Agent attempted waiver",
          by: BOT,
          at: "2026-12-30T00:00:00.000Z",
        }],
      },
      includeConnectivity: false,
    });
    expect(agentExc.verdict).toBe("fail");
    expect(agentExc.rejectedExceptions).toHaveLength(1);

    const humanExc = evaluateCheckpointFeasibility({
      baseline,
      candidate: intruding,
      policy: {
        ...policy,
        exceptions: [{
          id: "ex-pat",
          rule: "clearance-intrusion",
          elementIds: ["lp-1", "sa-exc-s1"],
          reason: "Temporary demo duct approved pending panel relocation",
          by: PAT,
          at: "2026-12-30T00:00:00.000Z",
        }],
      },
      includeConnectivity: false,
    });
    expect(humanExc.verdict).toBe("pass");
    expect(humanExc.findings.excepted).toEqual([
      expect.objectContaining({
        rule: "clearance-intrusion",
        elementIds: ["lp-1", "sa-exc-s1"],
        classification: "excepted",
        exception: expect.objectContaining({
          source: "policy_exception",
          exceptionId: "ex-pat",
          reason: "Temporary demo duct approved pending panel relocation",
          by: PAT,
        }),
      }),
    ]);
  });
});
