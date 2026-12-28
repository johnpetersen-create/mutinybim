// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, runEndIsOpen, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { PLUMBING_LINT_RULES } from "../src/lint";
import { FT, IN, VentBuilding } from "./issue-1128-fixtures";

const RULE = "water-straight-drop";
type Service = "domestic_cold_water" | "domestic_hot_water" | "domestic_hot_water_return";

function branch(x: number, y: number, kind: Service = "domestic_cold_water", capEnd = false) {
  const b = new VentBuilding();
  const pipe = {
    levelId: "lvl-1", system: { id: "water", name: "Water", kind },
    domain: "pipe", size: { shape: "pipe", nominalMm: IN, material: "copper" }, elevationMm: 10 * FT,
  } as const;
  b.ok({ type: "route_run", ...pipe, idPrefix: "main", points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] });
  const points = [{ x: 8 * FT, y: 0, elevationMm: 10 * FT }, { x: 8 * FT, y: 0, elevationMm: 6 * FT }];
  if (x !== 8 || y !== 0) points.push({ x: x * FT, y: y * FT, elevationMm: 6 * FT });
  b.ok({ type: "route_run", ...pipe, idPrefix: "branch", from: { kind: "run_branch", segmentId: "main-s1", face: "bottom" }, points, capEnd });
  return b;
}

function review(model: ModelState) {
  const engine = new LintEngine(PLUMBING_LINT_RULES);
  engine.build(model);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter(f => f.rule === RULE);
}

const findings = (...args: Parameters<typeof branch>) => review(branch(...args).head);

describe("water drop review", () => {
  it("recognizes a lavatory load at the branch end without a pipe link", () => {
    const b = branch(11, 0);
    b.ok({ type: "create_load_point", points: [{ hostId: "branch-s2", port: "end", connectionType: "LAV", mark: "LAV-1" }] });
    const tail = b.head.elements["branch-s2"];
    if (tail?.kind !== "run_segment") throw new Error("Missing branch end");
    expect(runEndIsOpen(b.head.elements, { elementId: tail.id, port: "end" })).toBe(false);
    expect(review(b.head)).toEqual([]);
  });

  it("compares a tail's heights in its own frame and reports the elbow on its own level", () => {
    const { head } = branch(11, 0);
    const tail = head.elements["branch-s2"];
    if (tail?.kind !== "run_segment") throw new Error("Missing branch end");
    const shifted = { ...tail, levelId: asElementId("lvl-2"), start: { ...tail.start, z: -4 * FT }, end: { ...tail.end, z: -4 * FT } };
    expect(review({ ...head, elements: { ...head.elements, [tail.id]: shifted } })).toMatchObject([
      { at: { level: "Level 1", x_ft: 8, y_ft: 0, z_ft: 6 } },
    ]);
  });

  it("does not treat a disconnected elbow as part of the drop", () => {
    const { head } = branch(11, 0);
    const elbow = head.elements["branch-f1"];
    if (elbow?.kind !== "run_fitting" || elbow.fittingType !== "elbow") throw new Error("Missing elbow");
    const ports = elbow.ports.map(p => p.link?.elementId === "branch-s1" ? { ...p, link: undefined } : p);
    expect(review({ ...head, elements: { ...head.elements, [elbow.id]: { ...elbow, ports } } })).toEqual([]);
  });

  it("identifies the tee, elbow, two pieces and main for an open end under the main", () => {
    expect(findings(11, 0)).toEqual([expect.objectContaining({
      severity: "info",
      elementIds: ["branch-f1", "branch-f2", "branch-s1", "branch-s2", "main-s1"],
    })]);
    expect(findings(5, 0, "domestic_hot_water")).toHaveLength(1);
  });

  it("leaves a straight drop and offsets beyond or beside the main alone", () => {
    expect(findings(8, 0)).toEqual([]);
    expect(findings(8, 3)).toEqual([]);
    expect(findings(24, 0)).toEqual([]);
  });

  it("leaves capped ends and return piping alone", () => {
    expect(findings(11, 0, "domestic_cold_water", true)).toEqual([]);
    expect(findings(11, 0, "domestic_hot_water_return")).toEqual([]);
  });
});
