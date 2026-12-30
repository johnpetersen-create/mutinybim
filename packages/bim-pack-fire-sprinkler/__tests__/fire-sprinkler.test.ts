/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_SETTINGS,
  activeClassRegistry,
  activeServiceRegistry,
  executeCommand,
  modelSetupOf,
  systemLineCode,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
  type Vec2,
} from "@permitzip/bim-kernel";
import { PackSet, WHOLE_MODEL_READ_SCOPE, installedFirstPartyPacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { createAddOnPreviewModel } from "@permitzip/bim-first-party/add-on-preview";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { runPackConformance } from "@permitzip/bim-pack";
import { measureIn } from "@permitzip/bim-units";
import {
  ALL_FIRE_SPRINKLER_LINT_RULES,
  FIRE_SPRINKLER_CLASS,
  FIRE_SPRINKLER_LINT,
  FIRE_SPRINKLER_PACK,
  FIRE_SPRINKLER_PACK_ID,
  FIRE_SPRINKLER_PACK_VERSION,
  FIRE_SPRINKLER_READ,
  FIRE_SPRINKLER_READS,
  FIRE_SPRINKLER_SERVICE,
  FIRE_SPRINKLER_SHOWCASE_SHEET,
  HAZARD_CRITERIA,
  STANDARD_K_FACTORS,
  TEMPERATURE_RATINGS,
  addOnPack,
  analyzeFireSprinklerNetwork,
  buildFireSprinklerShowcaseCommands,
  effectiveSpacingLimits,
  evaluateRoomCoverage,
  evaluateWallDistances,
  ftToMm,
  gabrielHeadPairs,
  listSprinklerHeads,
  pipeScheduleMaxHeads,
  setSpaceHazardCommands,
  sprinklerDischarge,
  sprinklerHeadCommands,
  sprinklerHeadPartType,
  sprinklerPipeRunCommands,
  sprinklerSpatialIndexOf,
  temperatureClassFromF,
} from "../src";

function emptyModel(id = "fp-sprinkler-test"): ModelState {
  return {
    modelId: id,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: {
      ...DEFAULT_SETTINGS,
      packs: [{ id: FIRE_SPRINKLER_PACK_ID, version: FIRE_SPRINKLER_PACK_VERSION }],
    },
  };
}

function runCommands(initial: ModelState, commands: readonly Command[]): ModelState {
  let model = initial;
  for (const command of commands) {
    const res = executeCommand(model, command);
    if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`);
    model = { ...res.model, revision: (model.revision + 1) as Revision };
  }
  return model;
}

function withSprinklerPack<T>(fn: () => T): T {
  const set = PackSet.create([...installedFirstPartyPacks(), FIRE_SPRINKLER_PACK]);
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

function lintSprinklerRules(model: ModelState) {
  const engine = new LintEngine();
  engine.build(model, []);
  return engine.check({ config: LINT_CONFIG }).filter((f) => f.rule.startsWith("fire_sprinkler."));
}

function rectRoomCommands(roomId: string, number: string, name: string, wFt: number, hFt: number, oxFt = 0, oyFt = 0): Command[] {
  const p = (x: number, y: number): Vec2 => ({ x: Math.round(ftToMm(oxFt + x)), y: Math.round(ftToMm(oyFt + y)) });
  return [
    {
      type: "add_architecture",
      levelId: "L1",
      walls: [
        { wallId: `${roomId}-w1`, start: p(0, 0), end: p(wFt, 0), thicknessMm: 150, heightMm: 3658 },
        { wallId: `${roomId}-w2`, start: p(wFt, 0), end: p(wFt, hFt), thicknessMm: 150, heightMm: 3658 },
        { wallId: `${roomId}-w3`, start: p(wFt, hFt), end: p(0, hFt), thicknessMm: 150, heightMm: 3658 },
        { wallId: `${roomId}-w4`, start: p(0, hFt), end: p(0, 0), thicknessMm: 150, heightMm: 3658 },
      ],
      openings: [],
      rooms: [
        {
          roomId,
          number,
          name,
          outline: [p(0, 0), p(wFt, 0), p(wFt, hFt), p(0, hFt)],
          heightMm: 3658,
        },
      ],
      casework: [],
    },
  ];
}

function readPack(model: ModelState, readId: string, input: unknown = {}) {
  const def = FIRE_SPRINKLER_READS.find((r) => r.id === readId);
  if (!def) throw new Error(`Missing read ${readId}`);
  return def.run(model, input, WHOLE_MODEL_READ_SCOPE);
}

describe("@permitzip/bim-pack-fire-sprinkler", () => {
  it("passes pack conformance cleanly with zero problems", () => {
    const result = runPackConformance(FIRE_SPRINKLER_PACK);
    expect(result).toEqual({ ok: true, problems: [] });
  });

  it("registers fire_sprinkler.head class, pre-action/deluge services, and inline codes", () => {
    withSprinklerPack(() => {
      const classes = activeClassRegistry();
      const headCls = classes.getClass(FIRE_SPRINKLER_CLASS.head);
      expect(headCls).toBeDefined();
      expect(headCls?.parent).toBe("mep.pipe_accessory");
      expect(headCls?.discipline).toBe("fire_protection");

      const services = activeServiceRegistry();
      expect(services.byId.has(FIRE_SPRINKLER_SERVICE.wet)).toBe(true);
      expect(services.byId.has(FIRE_SPRINKLER_SERVICE.dry)).toBe(true);
      expect(services.byId.has(FIRE_SPRINKLER_SERVICE.preaction)).toBe(true);
      expect(services.byId.has(FIRE_SPRINKLER_SERVICE.deluge)).toBe(true);

      const m = runCommands(emptyModel("svc-codes"), [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        ...sprinklerPipeRunCommands({
          idPrefix: "pre-main",
          levelId: "L1",
          system: { id: "sys-pre", kind: FIRE_SPRINKLER_SERVICE.preaction, name: "Pre-action main" },
          elevationMm: 3000,
          nominalMm: 100,
          points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }],
          pipeRole: "feed_main",
        }),
        ...sprinklerPipeRunCommands({
          idPrefix: "del-main",
          levelId: "L1",
          system: { id: "sys-del", kind: FIRE_SPRINKLER_SERVICE.deluge, name: "Deluge main" },
          elevationMm: 3000,
          nominalMm: 100,
          points: [{ x: 0, y: 2000 }, { x: 5000, y: 2000 }],
          pipeRole: "feed_main",
        }),
      ]);
      expect(systemLineCode(m.elements, "sys-pre")).toBe("FPP");
      expect(systemLineCode(m.elements, "sys-del")).toBe("FPX");
    });
  });

  describe("Pillar 1 & 3: NFPA 13 tables, typed discharges, and sprinkler head catalog", () => {
    it("computes Q = K * sqrt(P) in typed liquid flow units (NFPA 13 §28.2.4.4)", () => {
      // Worked example: K-5.6 at 7 psi => 5.6 * sqrt(7) = 14.8162 gpm
      const q56 = sprinklerDischarge(5.6, 7);
      expect(q56.kind).toBe("flow_liquid");
      expect(measureIn(q56, "gpm")).toBeCloseTo(14.816, 2);

      // Worked example: K-8.0 at 25 psi => 8.0 * 5 = 40.0 gpm
      const q80 = sprinklerDischarge(8.0, 25);
      expect(measureIn(q80, "gpm")).toBeCloseTo(40.0, 5);

      // Worked example: K-14.0 ESFR at 50 psi => 14 * sqrt(50) = 98.995 gpm
      const q140 = sprinklerDischarge(14.0, 50);
      expect(measureIn(q140, "gpm")).toBeCloseTo(98.995, 2);
    });

    it("resolves NFPA 13 Table 7.2.5.1 temperature classifications and Table 10.2.4.2.1 limits", () => {
      expect(temperatureClassFromF(155)).toBe("ordinary");
      expect(temperatureClassFromF(200)).toBe("intermediate");
      expect(temperatureClassFromF(286)).toBe("high");
      expect(temperatureClassFromF(360)).toBe("extra_high");
      expect(TEMPERATURE_RATINGS.ordinary.clause).toBe("NFPA 13 Table 7.2.5.1");
      expect(STANDARD_K_FACTORS.map((k) => k.nominalUs)).toContain(5.6);
      expect(STANDARD_K_FACTORS.map((k) => k.nominalUs)).toContain(14.0);

      const lightUnobs = effectiveSpacingLimits("light", "unobstructed");
      expect(lightUnobs.maxAreaFt2).toBe(225);
      expect(lightUnobs.maxSpacingFt).toBe(15);
      expect(lightUnobs.maxWallDistanceFt).toBe(7.5);
      expect(lightUnobs.densityGpmFt2).toBe(0.1);
      expect(lightUnobs.remoteAreaFt2).toBe(1500);

      const lightObs = effectiveSpacingLimits("light", "obstructed");
      expect(lightObs.maxAreaFt2).toBe(168);

      const oh1 = effectiveSpacingLimits("ordinary_1");
      expect(oh1.maxAreaFt2).toBe(130);
      expect(oh1.maxSpacingFt).toBe(15);
      expect(oh1.densityGpmFt2).toBe(0.15);

      const eh2 = effectiveSpacingLimits("extra_2");
      expect(eh2.maxAreaFt2).toBe(100);
      expect(eh2.maxSpacingFt).toBe(12);
      expect(eh2.maxWallDistanceFt).toBe(6);
      expect(eh2.densityGpmFt2).toBe(0.4);
      expect(eh2.remoteAreaFt2).toBe(2500);
      expect(HAZARD_CRITERIA.extra_2.spacingClause).toBe("NFPA 13 Table 10.2.4.2.1(c)");
    });

    it("resolves steel pipe-schedule head limits (NFPA 13 Table 23.7.2.2.1 & Table 23.7.3.2.1)", () => {
      expect(pipeScheduleMaxHeads(76.2, "ordinary")).toEqual(pipeScheduleMaxHeads(80, "ordinary"));
      expect(pipeScheduleMaxHeads(110, "ordinary")).toBeNull();
      expect(pipeScheduleMaxHeads(200, "ordinary")).toBeNull();
      expect(pipeScheduleMaxHeads(19, "light")).toBeNull(); // < 1 in. refused
      expect(pipeScheduleMaxHeads(25.4, "light")).toMatchObject({ nominalIn: 1, maxHeads: 2, clause: "NFPA 13 Table 23.7.2.2.1" });
      expect(pipeScheduleMaxHeads(32, "ordinary")).toMatchObject({ nominalIn: 1.25, maxHeads: 3, clause: "NFPA 13 Table 23.7.3.2.1" });
      expect(pipeScheduleMaxHeads(50, "ordinary")).toMatchObject({ nominalIn: 2, maxHeads: 10 });
      expect(pipeScheduleMaxHeads(65, "light")).toMatchObject({ nominalIn: 2.5, maxHeads: 30 });
      expect(pipeScheduleMaxHeads(65, "ordinary")).toMatchObject({ nominalIn: 2.5, maxHeads: 20 });
    });

    it("builds distinct 3D geometry & 2D symbols for pendent, upright, sidewall, and concealed heads", () => {
      for (const headType of ["pendent", "upright", "sidewall", "concealed"] as const) {
        const def = sprinklerHeadPartType({
          typeName: `Sample ${headType}`,
          headType,
          kFactor: 5.6,
          temperatureRatingF: 155,
          responseType: "quick",
        });
        expect(def.geometry.length).toBeGreaterThanOrEqual(2);
        expect(def.symbol.length).toBeGreaterThanOrEqual(2);
        expect(def.typeValues.fp_device_kind).toBe("sprinkler");
        expect(def.typeValues.fp_head_type).toBe(headType);
      }
    });
  });

  describe("Pillar 4: NFPA 13 spacing, wall distance, area, hazard, rating & pipe-network coordination rules", () => {
    it("passes with 0 findings on a compliant 24 ft x 24 ft Light Hazard 2x2 grid (12 ft spacing, 6 ft to walls, 144 ft²/head)", () => {
      withSprinklerPack(() => {
        const sys = { id: "sys-ok", kind: FIRE_SPRINKLER_SERVICE.wet, name: "Wet compliant" } as const;
        const m = runCommands(emptyModel("compliant-light"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-1", "101", "Office", 24, 24),
          ...setSpaceHazardCommands({ elementIds: ["rm-1"], hazardClass: "light" }),
          ...sprinklerPipeRunCommands({
            idPrefix: "main",
            levelId: "L1",
            system: sys,
            elevationMm: 3000,
            nominalMm: 65,
            points: [{ x: ftToMm(2), y: ftToMm(2) }, { x: ftToMm(2), y: ftToMm(20) }],
            pipeRole: "cross_main",
          }),
          {
            type: "route_run",
            idPrefix: "bl1",
            levelId: "L1",
            domain: "pipe",
            system: sys,
            elevationMm: 3000,
            size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
            points: [{ x: ftToMm(2), y: ftToMm(6) }, { x: ftToMm(18), y: ftToMm(6) }],
            from: { kind: "run_branch", segmentId: "main-s1" },
          },
          {
            type: "route_run",
            idPrefix: "bl1-arm",
            levelId: "L1",
            domain: "pipe",
            system: sys,
            elevationMm: 3000,
            size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
            points: [{ x: ftToMm(6), y: ftToMm(6) }, { x: ftToMm(6), y: ftToMm(6.5) }],
            from: { kind: "run_branch", segmentId: "bl1-s1" },
          },
          {
            type: "route_run",
            idPrefix: "bl2",
            levelId: "L1",
            domain: "pipe",
            system: sys,
            elevationMm: 3000,
            size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
            points: [{ x: ftToMm(2), y: ftToMm(18) }, { x: ftToMm(18), y: ftToMm(18) }],
            from: { kind: "run_branch", segmentId: "main-s1" },
          },
          {
            type: "route_run",
            idPrefix: "bl2-arm",
            levelId: "L1",
            domain: "pipe",
            system: sys,
            elevationMm: 3000,
            size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
            points: [{ x: ftToMm(6), y: ftToMm(18) }, { x: ftToMm(6), y: ftToMm(18.5) }],
            from: { kind: "run_branch", segmentId: "bl2-s1" },
          },
          ...sprinklerHeadCommands({
            partId: "h1", typeId: "t1", levelId: "L1", mark: "SP-1",
            position: { x: ftToMm(6), y: ftToMm(6.5) }, offsetMm: 3000, rotationDeg: 90,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
            connectTo: { elementId: "bl1-arm-s1", port: "end" },
          }),
          ...sprinklerHeadCommands({
            partId: "h2", typeId: "t2", levelId: "L1", mark: "SP-2",
            position: { x: ftToMm(18), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
            connectTo: { elementId: "bl1-s1", port: "end" },
          }),
          ...sprinklerHeadCommands({
            partId: "h3", typeId: "t3", levelId: "L1", mark: "SP-3",
            position: { x: ftToMm(6), y: ftToMm(18.5) }, offsetMm: 3000, rotationDeg: 90,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
            connectTo: { elementId: "bl2-arm-s1", port: "end" },
          }),
          ...sprinklerHeadCommands({
            partId: "h4", typeId: "t4", levelId: "L1", mark: "SP-4",
            position: { x: ftToMm(18), y: ftToMm(18) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
            connectTo: { elementId: "bl2-s1", port: "end" },
          }),
        ]);

        // Gabriel graph must yield the 4 orthogonal edges (~12 ft), NOT the ~17 ft diagonals!
        const heads = listSprinklerHeads(m);
        expect(gabrielHeadPairs(heads)).toHaveLength(4);

        const findings = lintSprinklerRules(m);
        expect(findings).toEqual([]);

        const net = analyzeFireSprinklerNetwork(m);
        expect(net.unconnectedHeadIds).toEqual([]);
        expect(net.systems[0]?.connectedHeadCount).toBe(4);
        expect(net.segmentById.get("main-s1")?.downstreamHeadCount).toBe(4);
        expect(net.segmentById.get("bl1-s1")?.downstreamHeadCount).toBe(2);
      });
    });

    it("triggers fire_sprinkler.max_head_spacing when adjacent heads exceed 15 ft (Light) or 12 ft (Extra Hazard) (NFPA 13 Table 10.2.4.2.1)", () => {
      withSprinklerPack(() => {
        // Worked example: 30 ft x 12 ft Light Hazard room with 2 heads at x=6 ft and x=24 ft => spacing = 18 ft > 15 ft max.
        const m = runCommands(emptyModel("over-spaced"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-os", "102", "Long Office", 30, 12),
          ...setSpaceHazardCommands({ elementIds: ["rm-os"], hazardClass: "light" }),
          ...sprinklerHeadCommands({
            partId: "h1", typeId: "t1", levelId: "L1", mark: "SP-1",
            position: { x: ftToMm(6), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
          ...sprinklerHeadCommands({
            partId: "h2", typeId: "t2", levelId: "L1", mark: "SP-2",
            position: { x: ftToMm(24), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
        ]);
        const findings = lintSprinklerRules(m).filter((f) => f.rule === FIRE_SPRINKLER_LINT.maxHeadSpacing);
        expect(findings).toHaveLength(1);
        expect(findings[0]?.message).toContain("NFPA 13 Table 10.2.4.2.1(a)");
        expect(findings[0]?.elementIds).toEqual(expect.arrayContaining(["rm-os", "h1", "h2"]));

        // Extra Hazard Group 1: 26 ft x 10 ft room with 2 heads 14 ft apart (<= 15 ft Light, but > 12 ft Extra Hazard!)
        const eh = runCommands(emptyModel("over-spaced-eh"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-eh", "201", "Paint Booth", 26, 10),
          ...setSpaceHazardCommands({ elementIds: ["rm-eh"], hazardClass: "extra_1" }),
          ...sprinklerHeadCommands({
            partId: "eh1", typeId: "te1", levelId: "L1", mark: "EH-1",
            position: { x: ftToMm(6), y: ftToMm(5) }, offsetMm: 3000,
            headType: "upright", kFactor: 11.2, temperatureRatingF: 286, responseType: "standard",
          }),
          ...sprinklerHeadCommands({
            partId: "eh2", typeId: "te2", levelId: "L1", mark: "EH-2",
            position: { x: ftToMm(20), y: ftToMm(5) }, offsetMm: 3000,
            headType: "upright", kFactor: 11.2, temperatureRatingF: 286, responseType: "standard",
          }),
        ]);
        const ehFindings = lintSprinklerRules(eh).filter((f) => f.rule === FIRE_SPRINKLER_LINT.maxHeadSpacing);
        expect(ehFindings).toHaveLength(1);
        expect(ehFindings[0]?.message).toContain("NFPA 13 Table 10.2.4.2.1(c)");
      });
    });

    it("triggers fire_sprinkler.min_head_spacing for heads < 6 ft apart (NFPA 13 §10.2.5.4 cold soldering)", () => {
      withSprinklerPack(() => {
        // Worked example: 2 heads placed 4 ft apart in a 16 ft x 12 ft room => cold soldering warning.
        const m = runCommands(emptyModel("cold-solder"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-cs", "103", "Small Office", 16, 12),
          ...setSpaceHazardCommands({ elementIds: ["rm-cs"], hazardClass: "light" }),
          ...sprinklerHeadCommands({
            partId: "h1", typeId: "t1", levelId: "L1", mark: "SP-1",
            position: { x: ftToMm(6), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
          ...sprinklerHeadCommands({
            partId: "h2", typeId: "t2", levelId: "L1", mark: "SP-2",
            position: { x: ftToMm(10), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
        ]);
        const findings = lintSprinklerRules(m).filter((f) => f.rule === FIRE_SPRINKLER_LINT.minHeadSpacing);
        expect(findings).toHaveLength(1);
        expect(findings[0]?.severity).toBe("warning");
        expect(findings[0]?.message).toContain("NFPA 13 §10.2.5.4");
      });
    });

    it("triggers fire_sprinkler.wall_distance for wall gap > S/2 (NFPA 13 §10.2.5.2.1) and < 4 in. (§10.2.5.3.1)", () => {
      withSprinklerPack(() => {
        // Worked example A: 20 ft x 12 ft Light Hazard room with 2 heads at x=10 ft and x=16 ft => west wall is 10 ft away (> 7.5 ft max).
        const farModel = runCommands(emptyModel("wall-far"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-wf", "104", "Wide Corridor", 20, 12),
          ...setSpaceHazardCommands({ elementIds: ["rm-wf"], hazardClass: "light" }),
          ...sprinklerHeadCommands({
            partId: "h1", typeId: "t1", levelId: "L1", mark: "SP-1",
            position: { x: ftToMm(10), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
          ...sprinklerHeadCommands({
            partId: "h2", typeId: "t2", levelId: "L1", mark: "SP-2",
            position: { x: ftToMm(16), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
        ]);
        const farFindings = lintSprinklerRules(farModel).filter((f) => f.rule === FIRE_SPRINKLER_LINT.wallDistance);
        expect(farFindings).toHaveLength(1);
        expect(farFindings[0]?.message).toContain("NFPA 13 §10.2.5.2.1");

        // Worked example B: head placed 2 in. (50 mm) from west wall (< 4 in. / 102 mm min).
        const closeModel = runCommands(emptyModel("wall-close"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-wc", "105", "Closet", 10, 10),
          ...setSpaceHazardCommands({ elementIds: ["rm-wc"], hazardClass: "light" }),
          ...sprinklerHeadCommands({
            partId: "hc", typeId: "tc", levelId: "L1", mark: "SP-C",
            position: { x: 50, y: ftToMm(5) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
        ]);
        const closeFindings = lintSprinklerRules(closeModel).filter((f) => f.rule === FIRE_SPRINKLER_LINT.wallDistance);
        expect(closeFindings.some((f) => f.message.includes("NFPA 13 §10.2.5.3.1"))).toBe(true);
      });
    });

    it("triggers fire_sprinkler.max_coverage_area when actual area/head exceeds NFPA 13 Table 10.2.4.2.1 limit", () => {
      withSprinklerPack(() => {
        // Worked example: 28 ft x 14 ft (392 ft²) Ordinary Hazard 1 room (max 130 ft²/head) with 2 heads at (7,7) and (21,7).
        // Spacing is 14 ft (<= 15 ft) and wall distance is 7 ft (<= 7.5 ft), but area/head = 196 ft² > 130 ft²!
        const m = runCommands(emptyModel("over-area"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-oa", "106", "Workshop", 28, 14),
          ...setSpaceHazardCommands({ elementIds: ["rm-oa"], hazardClass: "ordinary_1" }),
          ...sprinklerHeadCommands({
            partId: "h1", typeId: "t1", levelId: "L1", mark: "SP-1",
            position: { x: ftToMm(7), y: ftToMm(7) }, offsetMm: 3000,
            headType: "upright", kFactor: 8.0, temperatureRatingF: 200, responseType: "standard",
          }),
          ...sprinklerHeadCommands({
            partId: "h2", typeId: "t2", levelId: "L1", mark: "SP-2",
            position: { x: ftToMm(21), y: ftToMm(7) }, offsetMm: 3000,
            headType: "upright", kFactor: 8.0, temperatureRatingF: 200, responseType: "standard",
          }),
        ]);
        const areaFindings = lintSprinklerRules(m).filter((f) => f.rule === FIRE_SPRINKLER_LINT.maxCoverageArea);
        expect(areaFindings).toHaveLength(1);
        expect(areaFindings[0]?.message).toContain("NFPA 13 Table 10.2.4.2.1(b)");
        // Confirm spacing and wall rules did NOT false-positive on this 14 ft / 7 ft layout.
        expect(lintSprinklerRules(m).filter((f) => f.rule === FIRE_SPRINKLER_LINT.maxHeadSpacing)).toEqual([]);
        expect(lintSprinklerRules(m).filter((f) => f.rule === FIRE_SPRINKLER_LINT.wallDistance)).toEqual([]);
      });
    });

    it("triggers fire_sprinkler.unprotected_space and fire_sprinkler.missing_hazard_class (never silently passes)", () => {
      withSprinklerPack(() => {
        const m = runCommands(emptyModel("missing-and-unprotected"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          ...rectRoomCommands("rm-unp", "107", "Unprotected Storage", 16, 14, 0, 0),
          ...setSpaceHazardCommands({ elementIds: ["rm-unp"], hazardClass: "ordinary_2" }),
          ...rectRoomCommands("rm-nohaz", "108", "Unclassified Office", 12, 12, 20, 0),
          ...sprinklerHeadCommands({
            partId: "h-nohaz", typeId: "t-nh", levelId: "L1", mark: "SP-NH",
            position: { x: ftToMm(26), y: ftToMm(6) }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
          // Exempt room should NOT be flagged as unprotected.
          ...rectRoomCommands("rm-exempt", "109", "Noncombustible Chase", 4, 4, 36, 0),
          ...setSpaceHazardCommands({
            elementIds: ["rm-exempt"],
            hazardClass: "unprotected_exempt",
            hazardBasis: "NFPA 13 §9.2.1.1 noncombustible concealed space",
          }),
        ]);

        const findings = lintSprinklerRules(m);
        const unp = findings.filter((f) => f.rule === FIRE_SPRINKLER_LINT.unprotectedSpace);
        expect(unp).toHaveLength(1);
        expect(unp[0]?.elementIds).toEqual(["rm-unp"]);
        expect(unp[0]?.message).toContain("NFPA 13 §9.1.1");

        const missingHaz = findings.filter((f) => f.rule === FIRE_SPRINKLER_LINT.missingHazardClass);
        expect(missingHaz).toHaveLength(1);
        expect(missingHaz[0]?.elementIds).toContain("rm-nohaz");
        expect(missingHaz[0]?.message).toContain("NFPA 13 §4.3.1");
      });
    });

    it("triggers fire_sprinkler.unrated_head for missing K-factor/temp/response and non-dry pendent on dry system (NFPA 13 §7.2 / §8.2.2)", () => {
      withSprinklerPack(() => {
        const unratedType: PartTypeDefinition = {
          familyName: "Unrated Sprinkler",
          typeName: "Unrated placeholder",
          category: "pipe_accessory",
          typeParams: [{ name: "fp_device_kind", label: "Device kind", kind: "text", required: true }],
          typeValues: { fp_device_kind: "sprinkler" },
          instanceParams: [],
          tagFields: ["mark"],
          source: { kind: "builtin", libraryVersion: "1" },
          geometry: [{ kind: "cylinder", center: [0, 0, -20], axis: "z", radius: 15, height: 40 }],
          symbol: [{ kind: "circle", center: [0, 0], radius: 60 }],
          connectors: [{
            id: "inlet", label: "Inlet", domain: "pipe", systemKind: FIRE_SPRINKLER_SERVICE.wet,
            position: [0, 0, 0], direction: [0, 0, 1], shape: "round", diameter: 25.4, flowDirection: "in", role: "load",
          }],
        };

        const drySys = { id: "sys-dry", kind: FIRE_SPRINKLER_SERVICE.dry, name: "Dry garage" } as const;
        const m = runCommands(emptyModel("unrated-and-dry"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          {
            type: "place_part", partId: "h-unrated", typeId: "t-unrated", levelId: "L1", mark: "SP-UNR",
            partType: unratedType, position: { x: 1000, y: 1000 }, offsetMm: 3000, discipline: "fire_protection",
          },
          ...sprinklerPipeRunCommands({
            idPrefix: "dry-bl",
            levelId: "L1",
            system: drySys,
            elevationMm: 3000,
            nominalMm: 25.4,
            points: [{ x: 4000, y: 1000 }, { x: 7000, y: 1000 }],
            pipeRole: "branch_line",
          }),
          // Standard (non-dry-listed) pendent head connected to a DRY system -> violates NFPA 13 §8.2.2!
          ...sprinklerHeadCommands({
            partId: "h-dry-bad", typeId: "t-dry-bad", levelId: "L1", mark: "SP-DRYBAD",
            position: { x: 7000, y: 1000 }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "standard",
            systemKind: FIRE_SPRINKLER_SERVICE.dry,
            dryListed: false,
            connectTo: { elementId: "dry-bl-s1", port: "end" },
          }),
        ]);

        const unrated = lintSprinklerRules(m).filter((f) => f.rule === FIRE_SPRINKLER_LINT.unratedHead);
        expect(unrated).toHaveLength(2);
        expect(unrated.some((f) => f.elementIds.includes("h-unrated") && f.message.includes("NFPA 13 §7.2.2"))).toBe(true);
        expect(unrated.some((f) => f.elementIds.includes("h-dry-bad") && f.message.includes("NFPA 13 §8.2.2"))).toBe(true);
      });
    });

    it("triggers fire_sprinkler.pipe_network_sizing for < 1 in. branch line, > 2 heads on 1 in. pipe, and unconnected inlet", () => {
      withSprinklerPack(() => {
        const sys = { id: "sys-pipe", kind: FIRE_SPRINKLER_SERVICE.wet, name: "Wet pipe check" } as const;
        const m = runCommands(emptyModel("pipe-sizing"), [
          { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
          // 1) Undersized 3/4 in. (19 mm) branch line (< 1 in. / 25 mm min per NFPA 13 §16.3.9.2)
          ...sprinklerPipeRunCommands({
            idPrefix: "tiny-bl",
            levelId: "L1",
            system: sys,
            elevationMm: 3000,
            nominalMm: 19.05,
            points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }],
            pipeRole: "branch_line",
          }),
          // 2) 1 in. (25.4 mm) pipe serving 3 heads (exceeds 2-head steel pipe-schedule limit in Table 23.7.3.2.1)
          ...sprinklerPipeRunCommands({
            idPrefix: "onein-root",
            levelId: "L1",
            system: sys,
            elevationMm: 3000,
            nominalMm: 25.4,
            points: [{ x: 0, y: 4000 }, { x: 6000, y: 4000 }],
            pipeRole: "feed_main",
          }),
          {
            type: "route_run",
            idPrefix: "arm-a",
            levelId: "L1",
            domain: "pipe",
            system: sys,
            elevationMm: 3000,
            size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
            points: [{ x: 2000, y: 4000 }, { x: 2000, y: 4500 }],
            from: { kind: "run_branch", segmentId: "onein-root-s1" },
          },
          {
            type: "route_run",
            idPrefix: "arm-b",
            levelId: "L1",
            domain: "pipe",
            system: sys,
            elevationMm: 3000,
            size: { shape: "pipe", nominalMm: 25.4, material: "black_steel", spec: "sch40" },
            points: [{ x: 4000, y: 4000 }, { x: 4000, y: 4500 }],
            from: { kind: "run_branch", segmentId: "onein-root-s1" },
          },
          ...sprinklerHeadCommands({
            partId: "hs1", typeId: "ts1", levelId: "L1", mark: "PS-1",
            position: { x: 2000, y: 4500 }, offsetMm: 3000, rotationDeg: 90,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
            connectTo: { elementId: "arm-a-s1", port: "end" },
          }),
          ...sprinklerHeadCommands({
            partId: "hs2", typeId: "ts2", levelId: "L1", mark: "PS-2",
            position: { x: 4000, y: 4500 }, offsetMm: 3000, rotationDeg: 90,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
            connectTo: { elementId: "arm-b-s1", port: "end" },
          }),
          ...sprinklerHeadCommands({
            partId: "hs3", typeId: "ts3", levelId: "L1", mark: "PS-3",
            position: { x: 6000, y: 4000 }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
            connectTo: { elementId: "onein-root-s1", port: "end" },
          }),
          // 3) Unconnected head
          ...sprinklerHeadCommands({
            partId: "h-orphan", typeId: "t-orp", levelId: "L1", mark: "PS-ORP",
            position: { x: 9000, y: 4000 }, offsetMm: 3000,
            headType: "pendent", kFactor: 5.6, temperatureRatingF: 155, responseType: "quick",
          }),
        ]);

        const pipeFindings = lintSprinklerRules(m).filter((f) => f.rule === FIRE_SPRINKLER_LINT.pipeNetworkSizing);
        expect(pipeFindings.some((f) => f.elementIds.includes("tiny-bl-s1") && f.message.includes("NFPA 13 §16.3.9.2"))).toBe(true);
        expect(pipeFindings.some((f) => f.elementIds.includes("onein-root-s1") && f.message.includes("NFPA 13 Table 23.7.3.2.1"))).toBe(true);
        expect(pipeFindings.some((f) => f.elementIds.includes("h-orphan") && f.message.includes("NFPA 13 §16.3"))).toBe(true);
      });
    });

    it("covers every registered lint rule ID", () => {
      expect(ALL_FIRE_SPRINKLER_LINT_RULES).toHaveLength(8);
    });
  });

  describe("Showcase FP-620, pack reads, and refusal behavior", () => {
    it("counts the same physical heads in the classified room and its linked engineering space", () => {
      withSprinklerPack(() => {
        const preview = createAddOnPreviewModel("fp-linked-room", { optIn: [addOnPack] });
        const office = Object.values(preview.elements).find((el) => el.kind === "room" && el.number === "FP-101");
        if (!office) throw new Error("Missing office");
        const linked = runCommands(preview, [{ type: "make_spaces_from_rooms", roomIds: [office.id] }]);
        const space = Object.values(linked.elements).find((el) => el.kind === "space");
        if (!space) throw new Error("Missing engineering space");
        const model = runCommands(linked, setSpaceHazardCommands({ elementIds: [space.id], hazardClass: "light" }));
        const idx = sprinklerSpatialIndexOf(model);
        const room = idx.evaluationsBySpaceId.get(office.id);
        const result = idx.evaluationsBySpaceId.get(space.id);
        expect(result?.space.areaFt2).toBeCloseTo(576, 0);
        expect(result?.heads).toHaveLength(4);
        expect(result?.heads).toEqual(room?.heads);
        expect(result?.unprotected).toBe(false);
        expect(idx.heads).toHaveLength(8);
        const report = FIRE_SPRINKLER_READS.find((r) => r.id === FIRE_SPRINKLER_READ.coverageReport)!;
        expect(report.run(model, {}, { ...WHOLE_MODEL_READ_SCOPE, holdsAll: (kind: string) => kind !== "room" })).toMatchObject({ refused: expect.stringContaining("room") });
      });
    });

    it("checks a local S × L area, flow and pressure even where average area passes", () => {
      withSprinklerPack(() => {
        const preview = createAddOnPreviewModel("fp-unequal-grid", { optIn: [addOnPack] });
        const idx = sprinklerSpatialIndexOf(preview);
        const room = idx.spaces.find((sp) => sp.hazardClass === "ordinary_1")!;
        const at = (x: number, y: number) => ({ x: ftToMm(x), y: ftToMm(y) });
        const outline = [at(0, 0), at(20, 0), at(20, 10), at(0, 10)];
        const space = { ...room, outline, outlines: [outline], areaFt2: 200 };
        const heads = [4, 13].map((x, i) => ({
          ...idx.heads[i]!, position: at(x, 5), headType: "pendent" as const, kFactor: 5.6, minPressurePsi: 7,
        }));
        const result = evaluateRoomCoverage(space, heads);
        expect(result.actualAreaPerHeadFt2).toBe(100);
        expect(result.maxAreaExceeded).toBe(true);
        expect(result.governingAreaFt2).toBeCloseTo(140);
        expect(result.gridAreas[1]?.requiredFlowGpm).toBeCloseTo(21);
        expect(result.gridAreas[1]?.requiredPressurePsi).toBeCloseTo(14.0625, 4);
        const annex = outline.map(({ x, y }) => ({ x: x + ftToMm(20), y }));
        const grouped = evaluateRoomCoverage({ ...space, areaFt2: 400, outlines: [outline, annex] }, heads);
        expect(grouped.unprotected).toBe(true);
        expect(grouped.unprotectedOutlines).toBe(1);
        expect(grouped.governingAreaFt2).toBeCloseTo(140);
        const stricter = evaluateRoomCoverage(space, [{ ...heads[0]!, listedMaxAreaFt2: 90, listedMaxSpacingFt: 8 }, heads[1]!]);
        expect(stricter.effectiveLimits).toMatchObject({ maxAreaFt2: 90, maxSpacingFt: 8 });
        expect(stricter.overSpacedPairs).toHaveLength(1);
        const extended = evaluateRoomCoverage(space, heads.map((h, i) => ({
          ...h, coverageType: "extended", position: at(6 + i * 7, 5), listedMaxSpacingFt: 18, listedMaxAreaFt2: 300,
        })));
        expect(extended.coldSolderPairs[0]?.minimumFt).toBe(8);
        expect(extended.gridAreas).toHaveLength(0);
        // A short wall gap between adjacent spans, off any regular sample grid.
        const wall = [at(0, 0), at(26, 0), at(26, 10), at(0, 10)];
        const spaced = heads.map((h, i) => ({ ...h, position: at(i ? 20.18 : 5.15, 5) }));
        expect(evaluateWallDistances(wall, spaced, effectiveSpacingLimits("light")))
          .toContainEqual(expect.objectContaining({ kind: "too_far" }));
      });
    });

    it("does not apply steel head counts to a copper system", () => {
      withSprinklerPack(() => {
        const preview = createAddOnPreviewModel("fp-copper", { optIn: [addOnPack] });
        const elements = { ...preview.elements };
        for (const el of Object.values(elements)) {
          if (el.kind === "run_segment" && el.size.shape === "pipe") {
            // This run explicitly overrides C=120 in the steel example.
            // Clear that override before checking the copper material default.
            const values = { ...el.values };
            delete values["fire_sprinkler.hazen_williams_c"];
            elements[el.id] = { ...el, values, size: { ...el.size, material: "copper", nominalMm: 19.05 } };
          }
        }
        const result = analyzeFireSprinklerNetwork({ elements });
        const pipes = [...result.segmentById.values()];
        expect(pipes.length).toBeGreaterThan(2);
        for (const pipe of pipes) {
          expect(pipe).toMatchObject({ pipeScheduleMaxHeads: null, undersizedBranch: false, hazenWilliamsC: 150 });
          expect(pipe.scheduleNote).toMatch(/steel/i);
        }
      });
    });

    it("builds a clean preview model and Showcase sheet FP-620 with 0 sprinkler findings", () => {
      const preview = createAddOnPreviewModel("fp-preview", { optIn: [addOnPack] });
      expect(modelSetupOf(preview).pins).toContainEqual({ id: FIRE_SPRINKLER_PACK_ID, version: FIRE_SPRINKLER_PACK_VERSION });

      const sheets = Object.values(preview.elements).filter((el) => el.kind === "sheet");
      expect(sheets.some((s) => s.number === FIRE_SPRINKLER_SHOWCASE_SHEET.number)).toBe(true);

      withSprinklerPack(() => {
        const findings = lintSprinklerRules(preview);
        expect(findings).toEqual([]);

        const idx = sprinklerSpatialIndexOf(preview);
        expect(idx.heads).toHaveLength(8);

        const hazardReport = readPack(preview, FIRE_SPRINKLER_READ.hazardSummary) as {
          classifiedSpaces: number;
          rows: { number: string; headCount: number; actualAreaPerHeadFt2: number }[];
        };
        expect(hazardReport.classifiedSpaces).toBe(2);
        const office = hazardReport.rows.find((r) => r.number === "FP-101");
        const storage = hazardReport.rows.find((r) => r.number === "FP-102");
        expect(office).toMatchObject({ headCount: 4, actualAreaPerHeadFt2: 144 });
        expect(storage).toMatchObject({ headCount: 4, actualAreaPerHeadFt2: 120 });

        const headSched = readPack(preview, FIRE_SPRINKLER_READ.headSchedule) as {
          totalHeads: number;
          unratedHeads: number;
        };
        expect(headSched.totalHeads).toBe(8);
        expect(headSched.unratedHeads).toBe(0);

        const netSum = readPack(preview, FIRE_SPRINKLER_READ.networkSummary) as {
          systemCount: number;
          unconnectedHeadIds: string[];
          systems: { connectedHeadCount: number }[];
        };
        expect(netSum.systemCount).toBe(1);
        expect(netSum.unconnectedHeadIds).toEqual([]);
        expect(netSum.systems[0]?.connectedHeadCount).toBe(8);

        const cov = readPack(preview, FIRE_SPRINKLER_READ.coverageReport) as {
          roomCount: number;
          compliantRooms: number;
          nonCompliantRooms: number;
        };
        expect(cov.roomCount).toBe(2);
        expect(cov.compliantRooms).toBe(2);
        expect(cov.nonCompliantRooms).toBe(0);
      });
    });

    it("seeds into full Showcase when selected and leaves standard Showcase untouched otherwise", () => {
      const withPack = createShowcaseDemoModel("fp-showcase-on", { optIn: [addOnPack] });
      expect(modelSetupOf(withPack).pins).toContainEqual({ id: FIRE_SPRINKLER_PACK_ID, version: FIRE_SPRINKLER_PACK_VERSION });
      expect(
        Object.values(withPack.elements).some(
          (el) => el.kind === "sheet" && el.number === FIRE_SPRINKLER_SHOWCASE_SHEET.number,
        ),
      ).toBe(true);

      const withoutPack = createShowcaseDemoModel("fp-showcase-off");
      expect(modelSetupOf(withoutPack).pins).toEqual([]);
      expect(
        Object.values(withoutPack.elements).some(
          (el) => el.kind === "sheet" && el.number === FIRE_SPRINKLER_SHOWCASE_SHEET.number,
        ),
      ).toBe(false);
    });

    it("refuses malformed read inputs cleanly in plain words", () => {
      const preview = createAddOnPreviewModel("fp-refusal", { optIn: [addOnPack] });
      const badShowcase = readPack(preview, FIRE_SPRINKLER_READ.showcaseCommands, { levelId: "NO_SUCH_LEVEL" });
      expect(badShowcase).toMatchObject({ refused: expect.stringContaining("NO_SUCH_LEVEL") });

      const badUnknownKey = readPack(preview, FIRE_SPRINKLER_READ.coverageReport, { unknownOption: true });
      expect(badUnknownKey).toMatchObject({ refused: expect.stringContaining("fire_sprinkler.coverage_report input") });

      const cmds = buildFireSprinklerShowcaseCommands({ levelId: "L1", idPrefix: "alt" });
      expect(cmds.length).toBeGreaterThan(20);
    });
  });
});
