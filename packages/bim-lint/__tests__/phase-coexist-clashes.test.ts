/**
 * A pipe routed through an existing wall that the same phase demolishes is not
 * a clash: the wall is gone before the new work is built (`phasesCoexist`).
 * The wall kept until a later phase, or kept for good, still clashes.
 */
import { withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { config, engineFor, FT, IN, Model } from "./fixtures";

const CW = { id: "sys-cw", kind: "domestic_cold_water", name: "Cold water" } as const;
const PIPE_1 = { shape: "pipe", nominalMm: 1 * IN, material: "copper" } as const;

/** A 30 ft wall along x on Level 1 and a pipe crossing it at 10 ft, 3 ft up, with the wall's and the pipe's phases. */
function crossing(wallPhases: Omit<Extract<Command, { type: "set_element_phases" }>, "type" | "ids"> | null, pipePhase?: string): ModelState {
  return withUpgradePolicy(() => true, () => {
    const m = new Model();
    m.ok({ type: "create_phase", phaseId: "phase-later", name: "Later" });
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", size: { thicknessMm: 8 * IN, heightMm: 12 * FT }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 30 * FT, y: 0 } } });
    const pipe = m.ok({ type: "route_run", idPrefix: "cw", levelId: "lvl-1", domain: "pipe", size: PIPE_1, elevationMm: 3 * FT, system: CW, points: [{ x: 10 * FT, y: -3 * FT }, { x: 10 * FT, y: 3 * FT }] });
    if (wallPhases) m.ok({ type: "set_element_phases", ids: ["w"], ...wallPhases });
    if (pipePhase) m.ok({ type: "set_element_phases", ids: pipe.filter((id) => m.head.elements[id]?.kind === "run_segment"), phaseCreated: pipePhase });
    return m.head;
  });
}

const clashes = (model: ModelState) =>
  engineFor(model)
    .check({ config: config({ ruleset: "issue" }) })
    .filter((f) => f.rule.startsWith("clash-") && f.elementIds.includes("w"))
    .map((f) => f.rule);

describe("clashes follow phases", () => {
  it("a pipe through a wall that stays is a hard clash (control)", () => {
    expect(clashes(crossing(null))).toEqual(["clash-hard"]);
    expect(clashes(crossing({ phaseCreated: "phase-existing" }))).toEqual(["clash-hard"]);
  });

  it("no clash with an existing wall demolished in the phase that builds the pipe", () => {
    expect(clashes(crossing({ phaseCreated: "phase-existing", phaseDemolished: "phase-new" }))).toEqual([]);
  });

  it("no clash with a pipe built in a phase after the wall is gone", () => {
    expect(clashes(crossing({ phaseCreated: "phase-existing", phaseDemolished: "phase-new" }, "phase-later"))).toEqual([]);
  });

  it("still a clash while both stand: the wall is demolished only in a later phase", () => {
    expect(clashes(crossing({ phaseCreated: "phase-existing", phaseDemolished: "phase-later" }))).toEqual(["clash-hard"]);
  });
});

describe("part clearances follow phases", () => {
  function intrusions(...phases: [] | [owner: string, obstacle: string, demolished?: string]) {
    return withUpgradePolicy(() => true, () => {
      const m = new Model();
      m.placeRtu("owner", { x: 20 * FT, y: 20 * FT });
      m.placeRtu("obstacle", { x: 25 * FT, y: 20 * FT });
      m.ok({
        type: "set_part_clearances", id: "owner", scope: "instance",
        overrides: { access: { name: "Service access", purpose: "service_access", face: "front", depth: 4 * FT } },
      });
      if (phases.length) {
        const [ownerPhase, obstacleCreated, obstacleDemolished] = phases;
        m.ok({ type: "create_phase", phaseId: "phase-later", name: "Later" });
        m.ok({ type: "set_element_phases", ids: ["owner"], phaseCreated: ownerPhase });
        m.ok({ type: "set_element_phases", ids: ["obstacle"], phaseCreated: obstacleCreated, phaseDemolished: obstacleDemolished });
      }
      return engineFor(m.head).check({ config: config({ ruleset: "issue" }) })
        .filter((f) => f.rule === "clearance-intrusion")
        .map((f) => f.elementIds);
    });
  }

  it.each(["phase-new", "phase-later"])("ignores an obstacle demolished before new work in %s", (phase) => {
    expect(intrusions(phase, "phase-existing", "phase-new")).toEqual([]);
  });

  it("reports the same pair without phase assignments, during shared work and during temporary work", () => {
    const pair = [["obstacle", "owner"]];
    expect(intrusions()).toEqual(pair);
    expect(intrusions("phase-new", "phase-new")).toEqual(pair);
    expect(intrusions("phase-new", "phase-existing", "phase-later")).toEqual(pair);
    expect(intrusions("phase-new", "phase-new", "phase-new")).toEqual(pair);
  });
});
