/**
 * @jest-environment node
 *
 * Idea #252 from Mike's idea bank: a rain water leader drawn at 41° had to be
 * rebuilt by hand as straight, 45°, straight. The refusal said only which
 * headings pipe takes. It now names the nearest offset: the elbow and the
 * two leg lengths that get from the same start to the same end. Following it
 * (one point where the elbow goes) routes.
 */
import { DEFAULT_SETTINGS, planCommit, validateModel, type Command, type ModelState, type RunFitting, type RunSize } from "../src";
import { ductLegPlanIssue, offAngleOffset } from "../src/routing/route-angles";

const FT = 304.8;
const IN = 25.4;
const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "DCW 1" };
const PEX1: RunSize = { shape: "pipe", nominalMm: 1 * IN, material: "pex" };

let k = 0;
function submit(model: ModelState, command: Command) {
  return planCommit(model, [], { idempotencyKey: `off-angle-${++k}`, baseRevision: model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-10T00:00:00.000Z");
}
function ok(model: ModelState, command: Command): ModelState {
  const d = submit(model, command);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}
function empty(): ModelState {
  const m: ModelState = { modelId: "off-angle", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return ok(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
}

const L = 20 * FT;
const rad = (41 * Math.PI) / 180;
const end = { x: L * Math.cos(rad), y: L * Math.sin(rad) };
const route = (points: { x: number; y: number }[]): Command => ({ type: "route_run", idPrefix: "RL", levelId: "lvl-1", domain: "pipe", size: PEX1, elevationMm: 9 * FT, system: CW, points });

describe("an off-angle pipe leg: the refusal names the offset that works", () => {
  it("names a 45° elbow between a piece at 0° and a piece at 45°, with their lengths", () => {
    const d = submit(empty(), route([{ x: 0, y: 0 }, end]));
    expect(d.ok).toBe(false);
    if (d.ok) return;
    expect(d.error.message).toBe(
      `Leg 1 runs at 41°; this run's pipe elbows turn 45° or 90°, so draw it at a multiple of 90° or 45° from east-west. For this leg, try a 45° elbow with plan legs about 1'-11 11/16" at 0° and 18'-6 11/16" at 45°; add a point at the turn and check the whole route. For a deliberately skewed pipe system, enable Any plan heading in its system design; fitting turn angles still apply`,
    );
  });

  it("the lengths it names are the offset's: straight, then 45°, ends where the leg did, and routes", () => {
    const o = offAngleOffset({ ...end, z: 0 }, 41, [45], [45, 90]);
    expect(o).not.toBeNull();
    if (!o) return;
    expect(o.elbowDeg).toBe(45);
    expect(o.firstMm).toBeCloseTo(end.x - end.y, 6);
    expect(o.secondMm).toBeCloseTo(end.y * Math.SQRT2, 6);
    const m = ok(empty(), route([{ x: 0, y: 0 }, { x: o.firstMm, y: 0 }, end]));
    const elbows = Object.values(m.elements).filter((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow");
    expect(elbows).toHaveLength(1);
    expect(validateModel(m)).toEqual([]);
  });

  it("reports approximate lengths in metric and omits the suggestion for pitched or too-short legs", () => {
    const vector = { ...end, z: 0 };
    const metric = ductLegPlanIssue(0, vector, true, [45, 90], 0, "metric", 150);
    expect(metric).toMatch(/plan legs about .* mm/);
    expect(ductLegPlanIssue(0, { ...vector, z: -25 }, true, [45, 90], 0, "metric", 150)).not.toMatch(/plan legs/);
    expect(ductLegPlanIssue(0, vector, true, [45, 90], 0, "metric", 900)).not.toMatch(/plan legs/);
  });

  it("names no offset when the turn between the headings isn't one of the pipe's elbows", () => {
    // Headings on 30° steps (elbows of 60° and 90°): between 30° and 60° is a 30° turn, which no elbow makes.
    expect(offAngleOffset({ x: Math.cos(0.7), y: Math.sin(0.7), z: 0 }, 40.1, [30], [60, 90])).toBeNull();
  });
});
