/**
 * @jest-environment node
 *
 * Print Proof leaves out the lines that would have to be tested for what hides
 * them (`withoutHiddenLines`, in the kernel's drawing). Every Showcase sheet,
 * proofed from that shorter drawing and from the full one: the findings are the
 * same, and so is everything on the paper but lines.
 */
import { buildSheetSceneFor, elementsOfKind, sheetProof, type SheetScene } from "../src";
import { withoutHiddenLines } from "../src/drawing/proof-viewports";
import * as views from "../src/drawing/views";
import { createShowcaseDemoModel } from "../../bim-first-party/src/seed/showcase";

const PROJECT = { projectName: "MutinyBIM Showcase" };

/** Everything the sheet prints but its lines. */
const but = (s: SheetScene) => JSON.stringify({ ...s, primitives: s.primitives.filter((p) => p.kind !== "line") });
const lines = (s: SheetScene) => s.primitives.filter((p) => p.kind === "line").length;

it("proofs every Showcase sheet the same without hidden-line work as from the full drawing", () => {
  const model = createShowcaseDemoModel("print-proof-hidden-lines");
  const { buildSheetSceneFor: scene, drawView } = { ...views };
  const different: string[] = [];
  let findings = 0;
  let left = 0;
  const sheets = [...elementsOfKind(model.elements, "sheet")].filter((s) => !s.deleted);
  for (const sheet of sheets) {
    const short = sheetProof(model, sheet.id, PROJECT);
    const shortScene = buildSheetSceneFor(model, sheet.id, { ...PROJECT, includeMarkups: true, [withoutHiddenLines]: true });
    const spies = [
      jest.spyOn(views, "buildSheetSceneFor").mockImplementation((m, id, opts) => scene(m, id, { ...opts, [withoutHiddenLines]: false })),
      jest.spyOn(views, "drawView").mockImplementation((...a) => drawView(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9], a[10], false)),
    ];
    const full = sheetProof(model, sheet.id, PROJECT);
    for (const s of spies) s.mockRestore();
    const fullScene = buildSheetSceneFor(model, sheet.id, { ...PROJECT, includeMarkups: true });
    if (JSON.stringify(short) !== JSON.stringify(full)) different.push(`${sheet.number}: findings`);
    if (but(shortScene) !== but(fullScene)) different.push(`${sheet.number}: print`);
    findings += full.findings.length;
    left += lines(fullScene) - lines(shortScene);
  }
  expect(different).toEqual([]);
  expect(sheets.length).toBeGreaterThan(200);
  expect(findings).toBeGreaterThan(0);
  expect(left).toBeGreaterThan(10_000);
});
