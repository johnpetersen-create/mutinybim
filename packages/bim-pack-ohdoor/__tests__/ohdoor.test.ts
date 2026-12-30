/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  activeClassRegistry,
  classSolidsOf,
  executeCommand,
  openingKeepOutZones,
  planGraphicsOf,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Opening,
  type Revision,
} from "@permitzip/bim-kernel";
import { PackSet, WHOLE_MODEL_READ_SCOPE, installedFirstPartyPacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { runPackConformance } from "@permitzip/bim-pack";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import {
  OHDOOR_CLASS,
  OHDOOR_DEFAULT_BASIS,
  OHDOOR_PACK,
  OHDOOR_READ,
  OHDOOR_READS,
  buildOhdoorSchedule,
  buildOhdoorShowcaseCommands,
  ohdoorRollingCommands,
  ohdoorSectionalCommands,
  resolveRollingSpec,
  resolveSectionalSpec,
} from "../src";

function runCommands(initial: ModelState, commands: readonly Command[]): ModelState {
  let model = initial;
  for (const command of commands) {
    const res = executeCommand(model, command);
    if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`);
    model = { ...res.model, revision: (model.revision + 1) as Revision };
  }
  return model;
}

function emptyModel(id = "ohdoor-test"): ModelState {
  return {
    modelId: id,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function engineFor(model: ModelState): LintEngine {
  const engine = new LintEngine();
  engine.build(model, []);
  return engine;
}

function withOhdoor<T>(fn: () => T): T {
  const set = PackSet.create([...installedFirstPartyPacks(), OHDOOR_PACK]);
  return withPackSet(set, () => withUpgradePolicy(() => true, fn));
}

const LINT_CONFIG = {
  ...DEFAULT_LINT_CONFIG,
  ruleset: "issue" as const,
  tolerance_in: 0,
  soft_clearance_in: 0,
  structure_clearance_in: 0,
  scope_radius_ft: 0,
  include_linked: false,
  rule_overrides: {},
};

describe("@permitzip/bim-pack-ohdoor", () => {
  it("passes pack conformance cleanly with zero problems", () => {
    const result = runPackConformance(OHDOOR_PACK);
    expect(result).toEqual({ ok: true, problems: [] });
  });

  it("builds 3D class bodies for all four sectional lift types and rolling coiling doors", () => {
    withOhdoor(() => {
      let model = runCommands(emptyModel("bodies"), [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        {
          type: "create_element",
          elementId: "wall",
          kind: "wall",
          levelId: "L1",
          size: { thicknessMm: 250, heightMm: 7500 },
          placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 30000, y: 0 } },
        },
        ...ohdoorSectionalCommands({
          elementId: "d-std",
          typeId: "t-std",
          hostId: "wall",
          mark: "OHD-STD",
          s: 3000,
          widthMm: 3048,
          heightMm: 3048,
          liftType: "standard",
          operator: "trolley",
        }),
        ...ohdoorSectionalCommands({
          elementId: "d-hl",
          typeId: "t-hl",
          hostId: "wall",
          mark: "OHD-HL",
          s: 9000,
          widthMm: 3048,
          heightMm: 3048,
          liftType: "high_lift",
          highLiftMm: 1219,
          trackRadiusMm: 381,
          operator: "jackshaft",
          operatorSide: "right",
        }),
        ...ohdoorSectionalCommands({
          elementId: "d-vl",
          typeId: "t-vl",
          hostId: "wall",
          mark: "OHD-VL",
          s: 15000,
          widthMm: 3048,
          heightMm: 3048,
          liftType: "vertical_lift",
          operator: "jackshaft",
          operatorSide: "left",
        }),
        ...ohdoorSectionalCommands({
          elementId: "d-fr",
          typeId: "t-fr",
          hostId: "wall",
          mark: "OHD-FR",
          s: 21000,
          widthMm: 3048,
          heightMm: 3048,
          liftType: "follow_roof",
          highLiftMm: 450,
          roofPitchDeg: 18,
          operator: "jackshaft",
          springMount: "rear_torsion",
        }),
        ...ohdoorRollingCommands({
          elementId: "d-roll",
          typeId: "t-roll",
          hostId: "wall",
          mark: "OHD-ROLL",
          s: 27000,
          widthMm: 3048,
          heightMm: 3048,
          operator: "jackshaft",
          operatorSide: "right",
        }),
      ]);

      const reg = activeClassRegistry();
      const solidsOf = (id: string) => {
        const el = model.elements[id];
        if (!el || el.kind !== "opening") throw new Error(`missing ${id}`);
        return classSolidsOf(el, { elements: model.elements, floorMm: 0 }, reg) ?? [];
      };

      const maxZOf = (parts: ReturnType<typeof solidsOf>) =>
        Math.max(
          ...parts.flatMap((p) =>
            p.shape.form === "prism" ? [p.shape.z1] : p.shape.form === "run" ? [p.shape.a.z, p.shape.b.z] : [],
          ),
        );
      const maxYOf = (parts: ReturnType<typeof solidsOf>) =>
        Math.max(
          ...parts.flatMap((p) =>
            p.shape.form === "prism"
              ? p.shape.outline.map((pt) => pt.y)
              : p.shape.form === "run"
                ? [p.shape.a.y, p.shape.b.y]
                : [],
          ),
        );

      const stdParts = solidsOf("d-std");
      const hlParts = solidsOf("d-hl");
      const vlParts = solidsOf("d-vl");
      const frParts = solidsOf("d-fr");
      const rollParts = solidsOf("d-roll");

      // Every sectional door includes round torsion shaft + drums + springs (round runs).
      for (const parts of [stdParts, hlParts, vlParts, frParts]) {
        expect(parts.some((p) => p.shape.form === "run" && p.shape.size.shape === "round")).toBe(true);
      }

      // Vertical lift rises highest above the opening and stays close to the wall (no deep horizontal tracks).
      expect(maxZOf(vlParts)).toBeGreaterThan(maxZOf(hlParts));
      expect(maxZOf(hlParts)).toBeGreaterThan(maxZOf(stdParts));
      expect(maxYOf(vlParts)).toBeLessThan(600);
      expect(maxYOf(stdParts)).toBeGreaterThan(3500);
      expect(maxYOf(hlParts)).toBeGreaterThan(3000);

      // Follow-roof has sloped tracks where end z > start z along the upper run.
      const slopedTracks = frParts.filter(
        (p) => p.shape.form === "run" && p.shape.size.shape === "rect" && p.shape.b.y - p.shape.a.y > 1000 && p.shape.b.z > p.shape.a.z + 300,
      );
      expect(slopedTracks).toHaveLength(2);

      // Rolling door has hood above head, jamb guides, internal round barrel shaft, and compact projection (< 800 mm).
      expect(rollParts.some((p) => p.shape.form === "run" && p.shape.size.shape === "round")).toBe(true);
      expect(maxZOf(rollParts)).toBeGreaterThan(3400);
      expect(maxYOf(rollParts)).toBeLessThan(700);

      // Plan graphics produce dashed lines/polylines for both sectional and rolling classes.
      for (const id of ["d-std", "d-hl", "d-vl", "d-roll"]) {
        const el = model.elements[id] as Opening;
        const plan = planGraphicsOf(el, {
          elements: model.elements,
          scale: 48,
          levelId: "L1",
          detail: "medium",
          drawing: "view",
          lookingUp: false,
          connectedTo: () => null,
        });
        expect(plan?.some((g) => "dash" in g && g.dash === "dashed")).toBe(true);
      }

      // Check resolved specs carry generic planning basis disclaimer.
      expect(resolveSectionalSpec(model.elements["d-hl"] as Opening, model.elements).planningBasis).toBe(OHDOOR_DEFAULT_BASIS);
      expect(resolveRollingSpec(model.elements["d-roll"] as Opening, model.elements).planningBasis).toBe(OHDOOR_DEFAULT_BASIS);
    });
  });

  it("flags high-lift headroom clearance intrusion ONLY on a 3-dock-door + rolling wall, and clears when pipe moves out", () => {
    withOhdoor(() => {
      let model = runCommands(emptyModel("warehouse-dock"), [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        ...buildOhdoorShowcaseCommands("L1", "dock", { x: 0, y: 0 }),
      ]);

      const doorStd = model.elements["dock-door-std"] as Opening;
      const doorHl = model.elements["dock-door-hl"] as Opening;
      const doorVl = model.elements["dock-door-vl"] as Opening;
      const doorRoll = model.elements["dock-door-roll"] as Opening;

      // All four doors expose class-declared clearance zones through the kernel API.
      expect(openingKeepOutZones(model, doorStd).map((z) => z.id)).toEqual(["headroom", "sideroom-left", "sideroom-right", "operator-service"]);
      expect(openingKeepOutZones(model, doorHl).map((z) => z.id)).toEqual(["headroom", "sideroom-left", "sideroom-right", "operator-service"]);
      expect(openingKeepOutZones(model, doorVl).map((z) => z.id)).toEqual(["headroom", "sideroom-left", "sideroom-right", "operator-service"]);
      expect(openingKeepOutZones(model, doorRoll).map((z) => z.id)).toEqual(["hood-clearance", "sideroom-left", "sideroom-right", "operator-service"]);

      const engine = engineFor(model);
      const initial = engine.check({ config: LINT_CONFIG });
      const clearanceHits = initial.filter((f) => f.rule === "clearance-intrusion");
      const hardHits = initial.filter((f) => f.rule === "clash-hard");

      // Pipe at y = 1925, z = 4750 misses all solid steel tracks/hoods (0 hard clashes),
      // and intrudes into the high-lift door's headroom clearance zone ONLY!
      expect(hardHits).toEqual([]);
      expect(clearanceHits).toHaveLength(1);
      expect(clearanceHits[0]).toMatchObject({
        rule: "clearance-intrusion",
        subject: "headroom",
        elementIds: expect.arrayContaining(["dock-door-hl", "dock-pipe-s1"]),
      });
      expect(clearanceHits[0]?.message).toContain("Generic planning default");
      expect(clearanceHits[0]?.elementIds).not.toContain("dock-door-std");
      expect(clearanceHits[0]?.elementIds).not.toContain("dock-door-vl");
      expect(clearanceHits[0]?.elementIds).not.toContain("dock-door-roll");

      // Move the pipe out of the high-lift headroom zone (y + 3500 mm into warehouse bay):
      // incremental lintEdit resolves the exact clearance finding and leaves 0 findings!
      const beforeMove = model;
      const moveCmd: Command = { type: "move_elements", ids: ["dock-pipe-s1"], delta: { x: 0, y: 3500 } };
      model = runCommands(model, [moveCmd]);
      const delta = lintEdit(engine, {
        before: beforeMove,
        after: model,
        changedIds: ["dock-pipe-s1"],
        options: { config: LINT_CONFIG },
        budgetMs: 5000,
      });
      expect(delta.resolved).toContain(clearanceHits[0]!.id);
      expect(engineFor(model).check({ config: LINT_CONFIG }).filter((f) => f.rule === "clearance-intrusion")).toEqual([]);
    });
  });

  it("detects both hard clash through sectional tracks / rolling hood and resolves when pipe moves clear", () => {
    withOhdoor(() => {
      let model = runCommands(emptyModel("clash-tracks-and-hood"), [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        {
          type: "create_element",
          elementId: "wall",
          kind: "wall",
          levelId: "L1",
          size: { thicknessMm: 250, heightMm: 7000 },
          placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 16000, y: 0 } },
        },
        ...ohdoorSectionalCommands({
          elementId: "sec",
          typeId: "t-sec",
          hostId: "wall",
          mark: "S-1",
          s: 4000,
          widthMm: 3048,
          heightMm: 3048,
          liftType: "high_lift",
          highLiftMm: 1219,
          trackRadiusMm: 381,
          operator: "jackshaft",
        }),
        ...ohdoorRollingCommands({
          elementId: "roll",
          typeId: "t-roll",
          hostId: "wall",
          mark: "R-1",
          s: 12000,
          widthMm: 3048,
          heightMm: 3048,
          operator: "jackshaft",
        }),
        // Pipe 1 directly strikes the high-lift sectional horizontal track at z = 4648 mm, y = 1800 mm.
        {
          type: "route_run",
          idPrefix: "p-track",
          levelId: "L1",
          domain: "pipe",
          size: { shape: "pipe", nominalMm: 101.6, material: "black_steel" },
          elevationMm: 4648,
          insulation: null,
          system: { id: "cw-track", kind: "domestic_cold_water", name: "Dock cold water" },
          points: [{ x: 1500, y: 1800 }, { x: 6500, y: 1800 }],
        },
        // Pipe 2 directly strikes the rolling door coil hood at z = 3250 mm, y = 300 mm.
        {
          type: "route_run",
          idPrefix: "p-hood",
          levelId: "L1",
          domain: "pipe",
          size: { shape: "pipe", nominalMm: 101.6, material: "black_steel" },
          elevationMm: 3250,
          insulation: null,
          system: { id: "cw-hood", kind: "domestic_cold_water", name: "Dock cold water" },
          points: [{ x: 10000, y: 300 }, { x: 14000, y: 300 }],
        },
      ]);

      const hits = engineFor(model).check({ config: LINT_CONFIG });
      expect(hits.some((f) => f.rule === "clash-hard" && f.elementIds.includes("sec") && f.elementIds.includes("p-track-s1"))).toBe(true);
      expect(hits.some((f) => f.rule === "clash-hard" && f.elementIds.includes("roll") && f.elementIds.includes("p-hood-s1"))).toBe(true);
      expect(hits.some((f) => f.rule === "clearance-intrusion" && f.subject === "hood-clearance" && f.elementIds.includes("roll"))).toBe(true);

      // Move both pipes well clear into the room (y + 5000 mm): both hard clashes and clearance intrusions resolve.
      model = runCommands(model, [
        { type: "move_elements", ids: ["p-track-s1", "p-hood-s1"], delta: { x: 0, y: 5000 } },
      ]);
      const after = engineFor(model).check({ config: LINT_CONFIG });
      expect(after.filter((f) => f.rule === "clash-hard" || f.rule === "clearance-intrusion")).toEqual([]);
    });
  });

  it("populates schedule fields and ohdoor.schedule pack read with lift type, operator, clearances and electrical loads", () => {
    withOhdoor(() => {
      const model = runCommands(emptyModel("schedule"), [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        ...buildOhdoorShowcaseCommands("L1", "sched", { x: 0, y: 0 }),
      ]);

      const rows = buildOhdoorSchedule(model);
      expect(rows).toHaveLength(4);
      expect(rows.map((r) => [r.mark, r.classId, r.liftType, r.operator])).toEqual([
        ["OHD-1", OHDOOR_CLASS.sectional, "standard", "trolley"],
        ["OHD-2", OHDOOR_CLASS.sectional, "high_lift", "jackshaft"],
        ["OHD-3", OHDOOR_CLASS.sectional, "vertical_lift", "jackshaft"],
        ["OHD-4", OHDOOR_CLASS.rolling, "coiling", "jackshaft"],
      ]);
      expect(rows[0]?.electrical).toMatchObject({ motorized: true, voltageV: 120, phase: "1", hp: 0.5, va: 600 });
      expect(rows[1]?.electrical).toMatchObject({ motorized: true, voltageV: 208, phase: "3", hp: 0.75, va: 900 });
      expect(rows[3]?.headroomMm).toBeGreaterThan(400);
      expect(rows.every((r) => r.planningBasis === OHDOOR_DEFAULT_BASIS)).toBe(true);

      // Verify PACK_READ_POINT `ohdoor.schedule` and `ohdoor.showcase_commands` run cleanly.
      const readRow = OHDOOR_PACK.contributions
        .flatMap((c) => (c.pointId === "kernel.pack_read" ? c.items : []))
        .find((r): r is { id: string; run: (m: ModelState, input: unknown, scope: unknown) => unknown } =>
          typeof r === "object" && r !== null && "id" in r && r.id === OHDOOR_READ.schedule,
        );
      expect(readRow?.run(model, {}, WHOLE_MODEL_READ_SCOPE)).toEqual({
        planningBasis: OHDOOR_DEFAULT_BASIS,
        rows,
      });
    });
  });
});

it("respects vertical lift backroom when checking the overhead pipe", () => {
  withOhdoor(() => {
    const model = runCommands(emptyModel("override"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      ...buildOhdoorShowcaseCommands("L1", "dock", { x: 0, y: 0 }),
      { type: "set_element_values", elementIds: ["dock-type-vl"], values: { "ohdoor.backroom_mm": 2000 } },
    ]);
    const door = model.elements["dock-door-vl"];
    if (door?.kind !== "opening") throw new Error("Missing vertical lift door");
    const row = buildOhdoorSchedule(model).find((d) => d.elementId === door.id);
    expect(row).toMatchObject({ liftType: "vertical_lift", backroomMm: 2000 });
    const headroom = openingKeepOutZones(model, door).find((z) => z.id === "headroom");
    // A 250 mm wall centres on y = 0. The pipe at y = 1925 is 1800 mm beyond the inside face.
    expect(Math.max(...(headroom?.corners ?? []).map((p) => p.y))).toBe(2125);
    const engine = engineFor(model);
    const hits = engine.check({ config: LINT_CONFIG });
    const hit = hits.find((f) => f.rule === "clearance-intrusion" && f.subject === "headroom" && f.elementIds.includes(door.id));
    expect(hit?.elementIds).toContain("dock-pipe-s1");
    const moved = runCommands(model, [{ type: "move_elements", ids: ["dock-pipe-s1"], delta: { x: 0, y: 500 } }]);
    const change = lintEdit(engine, {
      before: model, after: moved, changedIds: ["dock-pipe-s1"], options: { config: LINT_CONFIG }, budgetMs: 5000,
    });
    expect(change.resolved).toContain(hit?.id);
  });
});

it("refuses incomplete overhead door schedules before substituting planning defaults", () => {
  withOhdoor(() => {
    const model = runCommands(emptyModel("read-scope"), [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      ...buildOhdoorShowcaseCommands("L1", "dock"),
    ]);
    const read = OHDOOR_READS.find((r) => r.id === OHDOOR_READ.schedule);
    if (!read) throw new Error("Missing schedule read");
    for (const missing of ["opening", "element_type"]) {
      const result = read.run(model, {}, { complete: false, holdsAll: (kind) => kind !== missing });
      expect(result).toMatchObject({ refused: expect.stringContaining(missing) });
    }
    const result = read.run(model, {}, { complete: false, holdsAll: (kind) => kind === "opening" || kind === "element_type" });
    expect(result).toMatchObject({ rows: buildOhdoorSchedule(model) });
  });
});
