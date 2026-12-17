// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * End-to-end `@permitzip/bim-script` tests for Issue #1061:
 * - `checks.setRoutingZoneRules(ctx, rules)` persists project rules via `set_routing_zone_rules`
 * - `checks.routingZones(ctx, options?)` evaluates layered + ad-hoc rules over routed pipes, walls, and spaces
 * - `sliceModel` auto-hydrates persisted project routing-zone rules for subsequent read scripts
 * - Domain & `onlyRuleIds` filters and validation refusals on duplicate rule IDs
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  executeCommand,
  organizationOf,
  validateModel,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type Level,
  type ModelState,
  type RoutingZoneReport,
  type RoutingZoneRule,
  type Space,
  type Wall,
} from "@permitzip/bim-kernel";
import {
  checks,
  defineScript,
  routes,
  runScript,
  sliceModel,
  units,
} from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

function applyCommands(initial: ModelState, commands: readonly Command[]): ModelState {
  let model = initial;
  for (const cmd of commands) {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} — ${res.error.message}`);
    model = { ...res.model, revision: asRevision(model.revision + 1) };
  }
  return model;
}

function baseModel(): ModelState {
  const level: Level = {
    id: asElementId("L1"),
    version: 1,
    authoredRev: {},
    kind: "level",
    name: "Level 1",
    elevationMm: 0,
  };
  const office: Space = {
    id: asElementId("sp-office"),
    version: 1,
    authoredRev: {},
    kind: "space",
    number: "101",
    name: "Office",
    levelId: level.id,
    bounds: {
      kind: "outline",
      outline: [
        { x: 0, y: 0 },
        { x: 8_000, y: 0 },
        { x: 8_000, y: 6_000 },
        { x: 0, y: 6_000 },
      ],
    },
    origin: { kind: "drawn" },
    ceilingHeightMm: 2_743,
  };
  const mechRoom: Space = {
    id: asElementId("sp-mech"),
    version: 1,
    authoredRev: {},
    kind: "space",
    number: "102",
    name: "Mechanical Room",
    levelId: level.id,
    bounds: {
      kind: "outline",
      outline: [
        { x: 8_000, y: 0 },
        { x: 14_000, y: 0 },
        { x: 14_000, y: 6_000 },
        { x: 8_000, y: 6_000 },
      ],
    },
    origin: { kind: "drawn" },
    ceilingHeightMm: 3_000,
  };
  const studWall: Wall = {
    id: asElementId("w-stud"),
    version: 1,
    authoredRev: {},
    kind: "wall",
    start: { x: 500, y: 1_000 },
    end: { x: 7_000, y: 1_000 },
    thickness: 120,
    height: 3_200,
    wallType: "Interior 2x4 Stud",
  };
  const cmuWall: Wall = {
    id: asElementId("w-cmu"),
    version: 1,
    authoredRev: {},
    kind: "wall",
    start: { x: 500, y: 4_500 },
    end: { x: 7_000, y: 4_500 },
    thickness: 200,
    height: 3_200,
    wallType: "CMU 8in",
  };
  const elements: Record<string, BimElement> = {
    [level.id]: level,
    [office.id]: office,
    [mechRoom.id]: mechRoom,
    [studWall.id]: studWall,
    [cmuWall.id]: cmuWall,
  };
  return {
    modelId: "wave7-rz-script",
    revision: asRevision(1),
    elements,
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

const PROJECT_RULE: RoutingZoneRule = {
  id: "project.pipe_zones",
  wallFaceClearanceMm: 5,
  label: "Conceal water piping in occupied rooms",
  severity: "warning",
  citation: { source: "Project MEP Spec §22 05 00" },
  appliesTo: { domains: ["pipe"] },
  allowedZones: ["wall_cavity", "ceiling_plenum"],
  disallowedWallTags: ["cmu", "concrete"],
  exemptSpacePatterns: ["mechanical", "utility", "riser", "shaft"],
};

describe("wave7 routing-zone script helpers (#1061)", () => {
  it("configures project rules via checks.setRoutingZoneRules, routes pipes, and evaluates checks.routingZones end-to-end", async () => {
    const initial = baseModel();
    let inlineReport: RoutingZoneReport | null = null;
    let exposedOfficeSegId = "";
    let cmuSegId = "";

    const configureAndRoute = defineScript({
      kind: "route",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const setRes = checks.setRoutingZoneRules(ctx, [PROJECT_RULE]);
        ctx.report("set_rules", setRes);

        const sys = { id: "sys-dcw", kind: "domestic_cold_water", name: "DCW" } as const;
        const size = routes.pipe(units.in(1), "copper");

        // 1. Inside stud wall cavity -> PASS
        routes.along(ctx, {
          level: "L1",
          domain: "pipe",
          system: sys,
          size,
          height: units.mm(1_200),
          points: [
            { x: units.mm(1_000), y: units.mm(1_000) },
            { x: units.mm(6_000), y: units.mm(1_000) },
          ],
        });

        // 2. Exposed in Office -> FAIL (routing_zone_violation)
        const exposedRun = routes.along(ctx, {
          level: "L1",
          domain: "pipe",
          system: sys,
          size,
          height: units.mm(1_500),
          points: [
            { x: units.mm(1_000), y: units.mm(2_500) },
            { x: units.mm(6_000), y: units.mm(2_500) },
          ],
        });
        exposedOfficeSegId = exposedRun.segment(1);

        // 3. Exposed in Mechanical Room (exempt) -> PASS
        routes.along(ctx, {
          level: "L1",
          domain: "pipe",
          system: sys,
          size,
          height: units.mm(1_500),
          points: [
            { x: units.mm(9_000), y: units.mm(2_500) },
            { x: units.mm(13_000), y: units.mm(2_500) },
          ],
        });

        // 4. Above Office ceiling (3000 > 2743) -> PASS (ceiling_plenum)
        routes.along(ctx, {
          level: "L1",
          domain: "pipe",
          system: sys,
          size,
          height: units.mm(3_000),
          points: [
            { x: units.mm(1_000), y: units.mm(3_200) },
            { x: units.mm(6_000), y: units.mm(3_200) },
          ],
        });

        // 5. Embedded parallel inside CMU 8in wall -> FAIL (routing_zone_disallowed_wall)
        const cmuRun = routes.along(ctx, {
          level: "L1",
          domain: "pipe",
          system: sys,
          size,
          height: units.mm(1_500),
          points: [
            { x: units.mm(1_000), y: units.mm(4_500) },
            { x: units.mm(6_000), y: units.mm(4_500) },
          ],
        });
        cmuSegId = cmuRun.segment(1);

        inlineReport = checks.routingZones(ctx);
        ctx.report("routing_zones", inlineReport);
      },
    });

    const out = await runScript(configureAndRoute, {
      slice: sliceModel(initial, configureAndRoute.manifest.reads),
      values: {},
      scriptHash: "wave7-rz-configure-and-route",
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    expect(inlineReport).not.toBeNull();
    expect(inlineReport!.ruleCount).toBe(1);
    expect(inlineReport!.checkedSegments).toBe(5);
    expect(inlineReport!.violations).toHaveLength(2);

    const bySeg = new Map(inlineReport!.violations.map((v) => [v.segmentId, v]));
    expect(bySeg.get(asElementId(exposedOfficeSegId))?.code).toBe("routing_zone_violation");
    expect(bySeg.get(asElementId(exposedOfficeSegId))?.zoneDetected).toBe("exposed");
    expect(bySeg.get(asElementId(cmuSegId))?.code).toBe("routing_zone_disallowed_wall");
    expect(bySeg.get(asElementId(cmuSegId))?.elementIds).toEqual([asElementId(cmuSegId), asElementId("w-cmu")]);

    // Apply edits onto the model and verify persistence + clean model invariants.
    const updated = applyCommands(initial, out.batches);
    expect(validateModel(updated)).toEqual([]);
    expect(organizationOf(updated).routingZoneRules).toEqual([PROJECT_RULE]);

    // Second script with scoped reads (no "organization" declared) still reads persisted project rules via auto-hydration.
    let rereadReport: RoutingZoneReport | null = null;
    let filteredReport: RoutingZoneReport | null = null;
    let adHocOverrideReport: RoutingZoneReport | null = null;

    const auditScript = defineScript({
      kind: "layout",
      reads: { kinds: ["run_segment", "wall", "space", "ceiling"] },
      parameters: {},
      run(ctx) {
        rereadReport = checks.routingZones(ctx);
        ctx.report("audit", rereadReport);
        filteredReport = checks.routingZones(ctx, { domains: ["duct"] });
        adHocOverrideReport = checks.routingZones(ctx, {
          onlyRuleIds: ["project.pipe_zones"],
          rules: [
            {
              ...PROJECT_RULE,
              // Ad-hoc override drops CMU restriction so only the exposed Office pipe fails
              disallowedWallTags: [],
            },
          ],
        });
      },
    });

    const auditOut = await runScript(auditScript, {
      slice: sliceModel(updated, auditScript.manifest.reads),
      values: {},
      scriptHash: "wave7-rz-audit",
    });
    expect(auditOut.kind).toBe("edits");
    if (auditOut.kind === "edits") expect(auditOut.batches).toEqual([]);
    expect(rereadReport!.ruleCount).toBe(1);
    expect(rereadReport!.violations).toHaveLength(2);
    expect(filteredReport!.checkedSegments).toBe(0);
    expect(filteredReport!.violations).toEqual([]);
    expect(adHocOverrideReport!.violations).toHaveLength(1);
    expect(adHocOverrideReport!.violations[0]?.segmentId).toBe(asElementId(exposedOfficeSegId));
  });

  it("rejects duplicate rule IDs in checks.setRoutingZoneRules", async () => {
    const initial = baseModel();
    const badScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        checks.setRoutingZoneRules(ctx, [PROJECT_RULE, PROJECT_RULE]);
      },
    });

    await expect(
      runScript(badScript, {
        slice: sliceModel(initial, badScript.manifest.reads),
        values: {},
        scriptHash: "wave7-rz-dup",
      }),
    ).rejects.toThrow(/listed twice/);
  });
});
