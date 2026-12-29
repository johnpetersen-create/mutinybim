/**
 * @jest-environment node
 *
 * Showcase sheet P-117 (#2326): a 4" PVC sanitary branch laid as found at 1/8 in. per ft. The note quotes the
 * invert at both ends of each piece before and after a 1/4 in. per ft grade with the sewer end held, the steps
 * routes.slope sends, run on a copy. The tags read each piece as it stands: grading it changes the print and undo
 * restores it. bim-script's pipe-grade-showcase test checks plumbing.previewPipeGrade gives the note's numbers.
 */
import {
  buildSheetSceneFor, planCommit, sheetProof, sceneToSvg, validateModel, withUpgradePolicy, type Changeset, type Command, type ModelState, type RunSegment,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  PIPE_GRADE_FOUND_IN_PER_FT, PIPE_GRADE_NOTE, PIPE_GRADE_PIECES, PIPE_GRADE_PLAN, PIPE_GRADE_SHEET, pipeGradeCommands, pipeGradeInverts,
} from "../src/seed/showcase-pipe-grade";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-pipe-grade");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, PIPE_GRADE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const words = (m: ModelState) => buildSheetSceneFor(m, PIPE_GRADE_SHEET, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
const actor = { id: "p117-test", name: "Pipe grade test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = [], key: string = command.type) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `p117-${key}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(`${key}: ${result.error.message}`);
  return result;
};
const piece = (m: ModelState, id: string) => m.elements[id] as RunSegment;

describe("Showcase P-117: pipe grade with a fixed end", () => {
  it("draws two pieces at 1/8 in. per ft falling to the sewer end, valid, on one sheet", () => {
    const [s1, s2] = PIPE_GRADE_PIECES.map((id) => piece(model, id));
    for (const seg of [s1!, s2!]) {
      expect(seg.kind).toBe("run_segment");
      const plan = Math.hypot(seg.start.x - seg.end.x, seg.start.y - seg.end.y);
      expect(((seg.end.z - seg.start.z) / plan) * 12).toBeCloseTo(PIPE_GRADE_FOUND_IN_PER_FT, 3);
    }
    expect(s1!.links.start).toBeFalsy();
    expect(validateModel(model).filter((i) => i.elementIds.some((id) => String(id).startsWith("p117-")))).toEqual([]);
    expect(model.elements[PIPE_GRADE_SHEET]).toMatchObject({ kind: "sheet", number: "P-117" });
    expect(model.elements["vp-p117-pipe-grade"]).toMatchObject({ kind: "viewport", sheetId: PIPE_GRADE_SHEET, viewId: PIPE_GRADE_PLAN });
  });

  it("the note prints each end's invert before and after, the sewer end held and the cap end raised", () => {
    const rows = pipeGradeInverts(model);
    const fixed = rows.find((r) => r.segmentId === PIPE_GRADE_PIECES[0] && r.end === "start")!;
    const free = rows.find((r) => r.segmentId === PIPE_GRADE_PIECES[1] && r.end === "end")!;
    expect(fixed.afterFt).toBe(fixed.beforeFt);
    // 14 ft from 1/8 to 1/4 in. per ft: the cap end rises 1.75 in.
    expect((free.afterFt - free.beforeFt) * 12).toBeCloseTo(1.75, 1);
    const printed = print(model).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replace(/&quot;/g, "\"");
    expect(printed).toContain("INVERTS BEFORE AND AFTER A GRADE WITH ONE END HELD");
    expect(printed).toContain(`(FIXED): INVERT ${fixed.beforeFt.toFixed(2)}' BEFORE, ${fixed.afterFt.toFixed(2)}' AFTER, HELD`);
    expect(printed).toContain(`(FREE): INVERT ${free.beforeFt.toFixed(2)}' BEFORE, ${free.afterFt.toFixed(2)}' AFTER`);
    expect(buildSheetSceneFor(model, PIPE_GRADE_SHEET, { projectName: "Showcase" }).textBlocks?.some((b) => b.itemId === PIPE_GRADE_NOTE)).toBe(true);
    expect(words(model)).toEqual(expect.arrayContaining([`${fixed.beforeFt.toFixed(2)}'`, `${free.beforeFt.toFixed(2)}'`]));
  });

  it("prints metric invert tags after a model unit change", () => {
    const metric = commit(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }).model;
    const proof = sheetProof(metric, PIPE_GRADE_SHEET, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => f.kind === "unit_leak" && f.source === "generated")).toEqual([]);
    expect(words(metric).some((text) => /^-.*mm$/.test(text))).toBe(true);
  });

  it("the tags read the pipe as it stands: grading changes the print to the previewed inverts, undo restores it", () => {
    const before = print(model);
    let head = model;
    const history: Changeset[] = [];
    for (const [i, command] of pipeGradeCommands().entries()) {
      const { model: next, changeset } = commit(head, command, history, `grade-${i}`);
      head = next;
      history.push(changeset);
    }
    const after = print(head);
    expect(after).not.toBe(before);
    const free = pipeGradeInverts(model).find((r) => r.segmentId === PIPE_GRADE_PIECES[1] && r.end === "end")!;
    // The cap end's tag now reads what the note previewed.
    const s2 = piece(head, PIPE_GRADE_PIECES[1]);
    expect(Math.abs(s2.end.z - piece(model, PIPE_GRADE_PIECES[1]).end.z)).toBeGreaterThan(40);
    expect(after.replace(/\s+/g, " ")).toContain(`${free.afterFt.toFixed(2)}'`);
    let restored = head;
    for (const [i, changeset] of [...history].reverse().entries()) {
      const undone = commit(restored, { type: "undo", revision: changeset.revision }, history, `undo-${i}`);
      restored = undone.model;
      history.push(undone.changeset);
    }
    expect(print(restored)).toBe(before);
  });
});
