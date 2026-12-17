/**
 * @jest-environment node
 *
 * #1112, the shared rule: a branch stays on its trunk's system unless an
 * add-on's `SERVICE_BRANCH_POINT` row lets the branch's service leave the
 * trunk's. An outside add-on (a test fixture, namespace `zzrl`) brings a relief
 * service that may leave the first-party wet sprinkler main, with no kernel edit. The takeoff
 * is the relief system's fitting hosted on the main, and the run graph treats
 * it as the boundary between the two systems.
 */
import { SERVICE_BRANCH_POINT, SERVICE_POINT, activeServiceRegistry, isUprightTop, readSetStillValid, runNeighbours, serviceBranchesFrom, serviceById, serviceContinuesFrom, validateModel } from "../src";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "../src/packs";
import { COPPER, FT, K15Model } from "./k15-fixtures";

const wet = serviceById("fire_protection_wet", activeServiceRegistry());
if (!wet) throw new Error("the first-party wet sprinkler service is the test's starting row");

const ADDON = definePack({ id: "zzrl", name: "Relief line test add-on", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
  contribute(SERVICE_POINT, [
    { ...wet, id: "zzrl.relief", label: "Relief (test add-on)" },
    { ...wet, id: "zzrl.plain", label: "Plain (test add-on)" },
    { ...wet, id: "zzrl.tap", label: "Takeoff only (test add-on)" },
  ]),
  contribute(SERVICE_BRANCH_POINT, [
    { id: "zzrl.relief", serviceId: "zzrl.relief", branchesFrom: ["fire_protection_wet"], continuesFrom: "any_open_end" },
    { id: "zzrl.tap", serviceId: "zzrl.tap", branchesFrom: ["fire_protection_wet"], continuesFrom: "takeoff_only" },
  ]),
]);

const MAIN = { id: "sys-main", kind: "fire_protection_wet", name: "Sprinkler main" };
const RELIEF = { id: "sys-relief", kind: "zzrl.relief", name: "Relief" };
const PLAIN = { id: "sys-plain", kind: "zzrl.plain", name: "Plain" };

function main(): K15Model {
  const m = new K15Model();
  m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 10 * FT, system: MAIN, points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }] });
  return m;
}
const offMain = (system: typeof MAIN, idPrefix: string, arriving = false) => ({
  type: "route_run" as const, idPrefix, levelId: "lvl-1", domain: "pipe" as const, size: COPPER(1), elevationMm: 10 * FT, system,
  points: arriving ? [{ x: 10 * FT, y: 6 * FT }, { x: 10 * FT, y: 0 }] : [{ x: 10 * FT, y: 0 }, { x: 10 * FT, y: 6 * FT }],
  ...(arriving ? { to: { kind: "run_branch" as const, segmentId: "main-s1" } } : { from: { kind: "run_branch" as const, segmentId: "main-s1" } }),
});

describe("a branch onto another service's run (#1112)", () => {
  it("the allowance runs one way: the row names the branching service and its trunks", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      expect(serviceBranchesFrom("zzrl.relief", "fire_protection_wet")).toBe(true);
      expect(serviceBranchesFrom("fire_protection_wet", "zzrl.relief")).toBe(false);
      expect(serviceBranchesFrom("zzrl.plain", "fire_protection_wet")).toBe(false);
      expect(serviceBranchesFrom("zzrl.relief", "zzrl.relief")).toBe(true);
      expect(serviceBranchesFrom("zzrl.relief", "not_a_service")).toBe(false);
      // Not across connectors: a pipe service never names its way onto a duct.
      expect(serviceBranchesFrom("zzrl.relief", "supply_air")).toBe(false);
    });
  });

  it.each([[false, "leaving"], [true, "arriving on"]])("a relief run %s the main is hosted on it as the relief system's own takeoff", (arriving) => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      m.ok(offMain(RELIEF, "rl", arriving));
      const takeoff = Object.values(m.head.elements).find((el) => el.kind === "run_fitting" && el.host?.segmentId === "main-s1");
      expect(takeoff).toMatchObject({ kind: "run_fitting", systemId: "sys-relief", host: { segmentId: "main-s1", s: 10 * FT } });
      expect(m.head.elements["main-s1"]).toMatchObject({ systemId: "sys-main", branches: [takeoff?.id] });
      expect(validateModel(m.head)).toEqual([]);
      // Each system's walk stops at the takeoff; a reader that wants the junction asks for it.
      expect(runNeighbours(m.head.elements, "main-s1")).toEqual([]);
      expect(runNeighbours(m.head.elements, "main-s1", { acrossSystems: true })).toEqual([takeoff?.id]);
      expect(runNeighbours(m.head.elements, takeoff?.id ?? "")).not.toContain("main-s1");
      expect(runNeighbours(m.head.elements, takeoff?.id ?? "", { acrossSystems: true })).toContain("main-s1");
    });
  });

  it("tracks the main's system when that service authorizes the takeoff", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      const before = m.head;
      const system = m.el(MAIN.id);
      const change = m.ok(offMain(RELIEF, "rl"));
      expect(readSetStillValid(before, change.readSet)).toBe(true);
      const changed = { ...before, elements: { ...before.elements, [MAIN.id]: { ...system, version: system.version + 1 } } };
      expect(readSetStillValid(changed, change.readSet)).toBe(false);
    });
  });

  it("undo removes only the hosted relief branch and restores the main", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      m.ok({ ...offMain(MAIN, "br"), points: [{ x: 20 * FT, y: 0 }, { x: 20 * FT, y: 6 * FT }] });
      const ids = Object.keys(m.head.elements).sort();
      const change = m.ok(offMain(RELIEF, "rl"));
      m.ok({ type: "undo", revision: change.revision });
      expect(Object.keys(m.head.elements).sort()).toEqual(ids);
      expect(m.seg("main-s1").branches).toEqual(["br-f1"]);
      expect(runNeighbours(m.head.elements, "main-s1", { acrossSystems: true })).toEqual(["br-f1"]);
      expect(validateModel(m.head)).toEqual([]);
    });
  });

  it("a same-system branch still joins the walk both ways", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      m.ok(offMain(MAIN, "br"));
      expect(runNeighbours(m.head.elements, "main-s1")).toEqual(["br-f1"]);
      expect(runNeighbours(m.head.elements, "br-f1")).toEqual(["br-s1", "main-s1"]);
    });
  });

  it("refuses a service whose row names no trunk, and the trunk's service on the relief line", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      expect(m.refused(offMain(PLAIN, "pl"))).toMatch(/is on Sprinkler main; branch it on that system$/);
      m.ok({ type: "route_run", idPrefix: "rl", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 10 * FT, system: RELIEF, points: [{ x: 0, y: 20 * FT }, { x: 30 * FT, y: 20 * FT }] });
      expect(m.refused({ ...offMain(MAIN, "back"), points: [{ x: 10 * FT, y: 20 * FT }, { x: 10 * FT, y: 26 * FT }], from: { kind: "run_branch", segmentId: "rl-s1" } })).toMatch(/is on Relief; branch it on that system$/);
    });
  });

  it("refuses a second system of the trunk's own kind, as before", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      expect(m.refused(offMain({ ...MAIN, id: "sys-main-2", name: "Sprinkler main 2" }, "m2"))).toMatch(/is on Sprinkler main; branch it on that system$/);
    });
  });

  it("a relief run continues from the open end of the main, and that joint is the same boundary", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      const change = m.ok({ type: "route_run", idPrefix: "rl", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 10 * FT, system: RELIEF, from: { kind: "run_end", elementId: "main-s1", port: "end" }, points: [{ x: 30 * FT, y: 0 }, { x: 40 * FT, y: 0 }] });
      expect(change.readSet[MAIN.id]).toBe(m.el(MAIN.id).version);
      expect(m.head.elements["rl-s1"]).toMatchObject({ systemId: "sys-relief", links: { start: { elementId: "main-s1", port: "end" } } });
      expect(m.head.elements["main-s1"]).toMatchObject({ systemId: "sys-main", links: { end: { elementId: "rl-s1", port: "start" } } });
      expect(validateModel(m.head)).toEqual([]);
      expect(runNeighbours(m.head.elements, "main-s1")).toEqual([]);
      expect(runNeighbours(m.head.elements, "rl-s1")).toEqual([]);
      expect(runNeighbours(m.head.elements, "main-s1", { acrossSystems: true })).toEqual(["rl-s1"]);
    });
  });

  it("refuses the other way round and a service with no row continuing from the main", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const m = main();
      const onward = (system: typeof MAIN, idPrefix: string, from: string) => ({ type: "route_run" as const, idPrefix, levelId: "lvl-1", domain: "pipe" as const, size: COPPER(2), elevationMm: 10 * FT, system, from: { kind: "run_end" as const, elementId: from, port: "end" }, points: [{ x: 30 * FT, y: 0 }, { x: 40 * FT, y: 0 }] });
      expect(m.refused(onward(PLAIN, "pl", "main-s1"))).toMatch(/is on Sprinkler main; continue it on that system$/);
      m.ok({ type: "route_run", idPrefix: "rl", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 10 * FT, system: RELIEF, points: [{ x: 0, y: 20 * FT }, { x: 30 * FT, y: 20 * FT }] });
      expect(m.refused({ ...onward(MAIN, "back", "rl-s1"), points: [{ x: 30 * FT, y: 20 * FT }, { x: 40 * FT, y: 20 * FT }] })).toMatch(/is on Relief; continue it on that system$/);
    });
  });

  it.each(["missing", "reversed"])("rejects a stored takeoff when the allowance is %s but both services remain", (change) => {
    const model = withPackSet(PackSet.create([ADDON]), () => {
      const built = main();
      built.ok(offMain(RELIEF, "rl"));
      expect(validateModel(built.head)).toEqual([]);
      return built.head;
    });
    const rows = ADDON.contributions.filter((c) => c.pointId !== SERVICE_BRANCH_POINT.id);
    if (change === "reversed") rows.push(contribute(SERVICE_BRANCH_POINT, [{ id: "zzrl.reverse", serviceId: MAIN.kind, branchesFrom: [RELIEF.kind] }]));
    withPackSet(PackSet.create([definePack(ADDON.manifest, rows)]), () => {
      expect(serviceBranchesFrom(MAIN.kind, RELIEF.kind)).toBe(change === "reversed");
      expect(validateModel(model)).toEqual([expect.objectContaining({ code: "profile_incompatible", elementIds: ["rl-f1", "main-s1"] })]);
    });
  });

  it("rejects a stored takeoff on a distinct system of the same service", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      const built = main();
      built.ok(offMain(RELIEF, "rl"));
      const relief = built.el(RELIEF.id);
      if (relief.kind !== "mep_system") throw new Error("Missing relief system");
      const elements = { ...built.head.elements, [relief.id]: { ...relief, systemKind: MAIN.kind } };
      expect(validateModel({ ...built.head, elements })).toEqual([expect.objectContaining({ code: "profile_incompatible", elementIds: ["rl-f1", "main-s1"] })]);
    });
  });

  it("without the add-on's row, an end-to-end joint is a validation issue", () => {
    // Read back the joint after disabling the add-on that allowed it.
    const m = withPackSet(PackSet.create([ADDON]), () => {
      const built = main();
      built.ok({ type: "route_run", idPrefix: "rl", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 10 * FT, system: RELIEF, from: { kind: "run_end", elementId: "main-s1", port: "end" }, points: [{ x: 30 * FT, y: 0 }, { x: 40 * FT, y: 0 }] });
      expect(validateModel(built.head)).toEqual([]);
      return built.head;
    });
    const issues = validateModel(m);
    expect(issues.map((i) => i.message)).toEqual(expect.arrayContaining([expect.stringMatching(/are on different systems$/)]));
    // The walk still stops at the joint, row or no row.
    expect(runNeighbours(m.elements, "main-s1")).toEqual([]);
  });

  it("keeps a version 1 branch row without continuesFrom usable at an open end", () => {
    const legacy = definePack({ id: "zzrl", name: "Relief line test add-on", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(SERVICE_POINT, [{ ...wet, id: "zzrl.relief", label: "Relief (test add-on)" }]),
      contribute(SERVICE_BRANCH_POINT, [{ id: "zzrl.relief", serviceId: "zzrl.relief", branchesFrom: ["fire_protection_wet"] }]),
    ]);
    withPackSet(PackSet.create([legacy]), () => {
      expect(serviceContinuesFrom("zzrl.relief", "fire_protection_wet")).toBe("any_open_end");
    });
  });

  it("continuing end to end needs the row's continuesFrom: a takeoff-only row branches but does not continue", () => {
    withPackSet(PackSet.create([ADDON]), () => {
      expect(serviceContinuesFrom("zzrl.relief", "fire_protection_wet")).toBe("any_open_end");
      expect(serviceContinuesFrom("zzrl.tap", "fire_protection_wet")).toBeNull();
      expect(serviceContinuesFrom("fire_protection_wet", "zzrl.relief")).toBeNull();
      const TAP = { id: "sys-tap", kind: "zzrl.tap", name: "Takeoff only" };
      const m = main();
      m.ok(offMain(TAP, "tp"));
      expect(m.refused({ type: "route_run", idPrefix: "tc", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 10 * FT, system: TAP, from: { kind: "run_end", elementId: "main-s1", port: "end" }, points: [{ x: 30 * FT, y: 0 }, { x: 40 * FT, y: 0 }] })).toMatch(/is on Sprinkler main; join it with a branch off its side or top, or continue it on that system$/);
    });
  });

  it("a stored end joint is checked in the direction its row allows, however it arrived", () => {
    // Made while the relief row allowed any open end; read back under a row that allows takeoffs only.
    const TAKEOFF_ONLY = definePack({ id: "zzrl", name: "Relief line test add-on", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(SERVICE_POINT, [{ ...wet, id: "zzrl.relief", label: "Relief (test add-on)" }]),
      contribute(SERVICE_BRANCH_POINT, [{ id: "zzrl.relief", serviceId: "zzrl.relief", branchesFrom: ["fire_protection_wet"], continuesFrom: "takeoff_only" }]),
    ]);
    const m = withPackSet(PackSet.create([ADDON]), () => {
      const built = main();
      built.ok({ type: "route_run", idPrefix: "rl", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 10 * FT, system: RELIEF, from: { kind: "run_end", elementId: "main-s1", port: "end" }, points: [{ x: 30 * FT, y: 0 }, { x: 40 * FT, y: 0 }] });
      return built.head;
    });
    withPackSet(PackSet.create([TAKEOFF_ONLY]), () => {
      expect(validateModel(m).map((i) => i.message)).toEqual(expect.arrayContaining([expect.stringMatching(/are on different systems$/)]));
    });
  });

  it("uses the upright boundary for a continuation and rejects degenerate or invalid directions", () => {
    const start = { x: 0, y: 0, z: 0 };
    const top = (x: number, z: number) => isUprightTop({ start, end: { x, y: 0, z } }, "end");
    expect(top(500, 500)).toBe(true);
    expect(top(500, 490)).toBe(false);
    expect(top(0, 0)).toBe(false);
    expect(top(Number.NaN, 500)).toBe(false);
    expect(top(0, Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("the upper end of an upright piece is its top, whichever way it was drawn", () => {
    expect(isUprightTop({ start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 0, z: 3000 } }, "end")).toBe(true);
    expect(isUprightTop({ start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 0, z: 3000 } }, "start")).toBe(false);
    expect(isUprightTop({ start: { x: 0, y: 0, z: 3000 }, end: { x: 0, y: 0, z: 0 } }, "start")).toBe(true);
    // A level or gently sloped piece has no top end.
    expect(isUprightTop({ start: { x: 0, y: 0, z: 0 }, end: { x: 3000, y: 0, z: 60 } }, "end")).toBe(false);
  });
});
