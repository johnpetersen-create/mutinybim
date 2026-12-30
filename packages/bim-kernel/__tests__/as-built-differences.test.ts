/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
import {
  asBuiltDifferences,
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  NO_RECORDED_REASON,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "../src";
import { dispositionRecordId } from "../src/findings/api";

const ACTOR = { id: "user-engineer", name: "A. Engineer", kind: "human" } as const;

function applyAll(initial: ModelState, commands: readonly Command[]): ModelState {
  let state = initial;
  for (const cmd of commands) {
    const res = withUpgradePolicy(() => true, () => executeCommand(state, cmd, { actor: ACTOR }));
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${JSON.stringify(res.error)}`);
    state = res.model;
  }
  return state;
}

describe("asBuiltDifferences (#2261)", () => {
  const level1 = asElementId("lvl-1");
  const typeA = asElementId("type-wall-a");
  const typeB = asElementId("type-wall-b");
  const wallMoved = asElementId("w-moved");
  const wallResized = asElementId("w-resized");
  const wallMovedAndResized = asElementId("w-both");
  const wallRetyped = asElementId("w-retyped");
  const wallRemoved = asElementId("w-removed");
  const wallAdded = asElementId("w-added");
  const wallUnchanged = asElementId("w-same");

  function buildBaseline(): ModelState {
    const base: ModelState = { modelId: "asbuilt-test", revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
    return applyAll(base, [
      { type: "create_level", levelId: level1, name: "Level 1", elevationMm: 0 },
      { type: "create_element_type", typeId: typeA, name: "Type A Partition (150 mm)", classId: "gen.generic_model", forKinds: ["wall"], size: { thicknessMm: 150 } },
      { type: "create_element_type", typeId: typeB, name: "Type B Fire Wall (200 mm)", classId: "gen.generic_model", forKinds: ["wall"], size: { thicknessMm: 200 } },
      { type: "create_element", elementId: wallMoved, kind: "wall", levelId: level1, typeId: typeA, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-1" } },
      { type: "create_element", elementId: wallResized, kind: "wall", levelId: level1, typeId: typeA, placement: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 6000, y: 3000 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-2" } },
      { type: "create_element", elementId: wallMovedAndResized, kind: "wall", levelId: level1, typeId: typeA, placement: { kind: "line", start: { x: 0, y: 6000 }, end: { x: 4000, y: 6000 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-3" } },
      { type: "create_element", elementId: wallRetyped, kind: "wall", levelId: level1, typeId: typeA, placement: { kind: "line", start: { x: 0, y: 9000 }, end: { x: 6000, y: 9000 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-4" } },
      { type: "create_element", elementId: wallRemoved, kind: "wall", levelId: level1, typeId: typeA, placement: { kind: "line", start: { x: 0, y: 12000 }, end: { x: 6000, y: 12000 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-5" } },
      { type: "create_element", elementId: wallUnchanged, kind: "wall", levelId: level1, typeId: typeA, placement: { kind: "line", start: { x: 0, y: 15000 }, end: { x: 6000, y: 15000 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-6" } },
    ] as Command[]);
  }

  it("classifies moved, resized, retyped, added, removed, and combined changes with linked reasons and honesty invariant", () => {
    const baseline = buildBaseline();
    const findingId = `lint_rule:clash-hard:${wallMovedAndResized}|${wallMoved}`;
    const asBuilt = applyAll(baseline, [
      // 1. W-1 moved 300 mm east, 400 mm north (planar = 500 mm), linked to a field_verify question
      { type: "move_wall", wallId: wallMoved, delta: { x: 300, y: 400 } },
      {
        type: "add_question",
        questions: [{
          questionId: "fv-w1",
          type: "field_verify",
          number: "FV-1",
          askOf: "Contractor",
          text: "Existing pier required shifting W-1 by 500 mm.",
          anchor: { elementIds: [wallMoved] },
        }],
      },
      { type: "answer_question", questionId: "fv-w1", answer: "Confirmed on site.", at: "2026-11-10T10:00:00.000Z" },

      // 2. W-2 resized (thickness 150 -> 250 mm) with NO recorded reason!
      { type: "set_element_thickness", elementIds: [wallResized], thicknessMm: 250 },

      // 3. W-3 BOTH moved (extended from 4000 to 6000 mm -> midpoint shifts 1000 mm) AND resized (length + thickness), linked to a finding decision + determination
      { type: "set_element_placement", elementId: wallMovedAndResized, placement: { kind: "line", levelId: level1, start: { x: 0, y: 6000 }, end: { x: 6000, y: 6000 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } },
      { type: "set_element_thickness", elementIds: [wallMovedAndResized], thicknessMm: 200 },
      {
        type: "record_finding_disposition",
        findingId,
        sourceVersion: "1",
        action: "accepted_known",
        reason: "Extended W-3 in field to enclose chase.",
        at: "2026-11-11T09:00:00.000Z",
      },
      {
        type: "record_determination",
        determinationId: "det-w3",
        subject: { kind: "element", id: wallMovedAndResized },
        key: "layout.chase_extension",
        value: "6000 mm",
        title: "Extend W-3 to enclose chase",
        reasoning: "Field chase required 2 m wall extension.",
        privateNote: "INTERNAL SECRET DO NOT LEAK",
        decidedBy: "A. Engineer",
        decidedAt: "2026-11-11T10:00:00.000Z",
        confidence: "high",
      },

      // 4. W-4 retyped from typeA to typeB (also changes thickness via type), linked to a recorded divergence
      { type: "set_element_type", elementIds: [wallRetyped], typeId: typeB },
      {
        type: "record_divergence",
        divergenceId: "div-w4",
        designBasis: { elementIds: [wallRetyped] },
        approvedProduct: { label: "Fire-rated Type B assembly" },
        approvedBy: "A. Engineer",
        at: "2026-11-12T10:00:00.000Z",
        notes: "Upgraded to 2-hour rated partition per inspector comment.",
      },

      // 5. W-5 removed with NO recorded reason
      { type: "delete_elements", ids: [wallRemoved], policy: "refuse" },

      // 6. W-added added with NO recorded reason
      { type: "create_element", elementId: wallAdded, kind: "wall", levelId: level1, typeId: typeA, placement: { kind: "line", start: { x: 8000, y: 0 }, end: { x: 10000, y: 0 } }, size: { thicknessMm: 150, heightMm: 3000 }, values: { mark: "W-7" } },
    ] as Command[]);

    const report = asBuiltDifferences(baseline, asBuilt);
    const byId = new Map(report.differences.map((d) => [d.elementId, d]));

    // Unchanged wall is not reported as a difference
    expect(byId.has(wallUnchanged)).toBe(false);
    expect(report.counts).toEqual({
      total: 6,
      moved: 2, // W-1 and W-3
      resized: 3, // W-2, W-3, W-4 (retype also changed thickness 150 -> 200)
      retyped: 1, // W-4
      added: 1, // W-added
      removed: 1, // W-5
      withReason: 3, // W-1, W-3, W-4
      withoutReason: 3, // W-2, W-5, W-added
    });

    // W-1: moved 500 mm planar with field_verify reason
    const d1 = byId.get(wallMoved)!;
    expect(d1.categories).toEqual(["moved"]);
    expect(d1.movement).toEqual({ dxMm: 300, dyMm: 400, dzMm: 0, planarMm: 500, verticalMm: 0, distance3dMm: 500 });
    expect(d1.hasRecordedReason).toBe(true);
    expect(d1.reasons.some((r) => r.kind === "question" && r.recordType === "field_verify" && r.label === "FV-1")).toBe(true);
    expect(d1.reasonSummary).toContain("FV-1 (answered)");

    // W-2: resized only, NO recorded reason -> honesty invariant!
    const d2 = byId.get(wallResized)!;
    expect(d2.categories).toEqual(["resized"]);
    expect(d2.movement).toBeNull();
    expect(d2.resize?.before).toContain("thickness 150 mm");
    expect(d2.resize?.after).toContain("thickness 250 mm");
    expect(d2.hasRecordedReason).toBe(false);
    expect(d2.reasons).toEqual([]);
    expect(d2.reasonSummary).toBe(NO_RECORDED_REASON);

    // W-3: BOTH moved AND resized, linked to finding decision + determination, privateNote never leaked!
    const d3 = byId.get(wallMovedAndResized)!;
    expect(d3.categories).toEqual(["moved", "resized"]);
    expect(d3.movement?.planarMm).toBe(1000);
    expect(d3.resize?.changes.map((c) => c.dimension).sort()).toEqual(["length", "thickness"]);
    expect(d3.hasRecordedReason).toBe(true);
    expect(d3.reasons.some((r) => r.kind === "finding_decision" && r.id === dispositionRecordId(findingId, "1"))).toBe(true);
    expect(d3.reasons.some((r) => r.kind === "determination" && r.id === "det-w3")).toBe(true);
    expect(JSON.stringify(d3)).not.toContain("INTERNAL SECRET DO NOT LEAK");

    // W-4: retyped with resolved type names + divergence reason
    const d4 = byId.get(wallRetyped)!;
    expect(d4.categories).toContain("retyped");
    expect(d4.retype).toEqual({
      beforeTypeId: typeA,
      beforeTypeName: "Type A Partition (150 mm)",
      afterTypeId: typeB,
      afterTypeName: "Type B Fire Wall (200 mm)",
    });
    expect(d4.hasRecordedReason).toBe(true);
    expect(d4.reasons.some((r) => r.kind === "divergence" && r.id === "div-w4")).toBe(true);

    // W-5: removed, no recorded reason
    const d5 = byId.get(wallRemoved)!;
    expect(d5.categories).toEqual(["removed"]);
    expect(d5.hasRecordedReason).toBe(false);
    expect(d5.reasonSummary).toBe(NO_RECORDED_REASON);

    // W-added: added, no recorded reason
    const d6 = byId.get(wallAdded)!;
    expect(d6.categories).toEqual(["added"]);
    expect(d6.hasRecordedReason).toBe(false);
    expect(d6.reasonSummary).toBe(NO_RECORDED_REASON);
  });

  it("supports scoping by elementIds, kinds, and levelIds and ignores retracted finding decisions", () => {
    const baseline = buildBaseline();
    const findingId = `lint_rule:clash-hard:${wallResized}|${wallMoved}`;
    const asBuilt = applyAll(baseline, [
      { type: "set_element_thickness", elementIds: [wallResized], thicknessMm: 220 },
      { type: "record_finding_disposition", findingId, sourceVersion: "1", action: "accepted_known", reason: "Accepted initially.", at: "2026-11-11T09:00:00.000Z" },
      { type: "record_finding_disposition", findingId, sourceVersion: "1", action: "retracted", reason: "No longer accepted.", at: "2026-11-12T09:00:00.000Z" },
    ] as Command[]);

    const scoped = asBuiltDifferences(baseline, asBuilt, { elementIds: [wallResized], kinds: ["wall"], levelIds: [level1] });
    expect(scoped.counts).toEqual({ total: 1, moved: 0, resized: 1, retyped: 0, added: 0, removed: 0, withReason: 0, withoutReason: 1 });
    expect(scoped.differences[0]?.hasRecordedReason).toBe(false);
    expect(scoped.differences[0]?.reasonSummary).toBe(NO_RECORDED_REASON);

    const otherLevel = asBuiltDifferences(baseline, asBuilt, { levelIds: ["lvl-other"] });
    expect(otherLevel.counts.total).toBe(0);
  });
});
