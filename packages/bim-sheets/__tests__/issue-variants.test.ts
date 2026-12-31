/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, issueVariantSnapshotPin, projectIssueVariant, sceneToSvg, type BimElement, type DrawingItem, type IssueVariantSelection,
  type ModelState, type Sheet, type ViewElement, type Viewport, type Wall, type WallRecess } from "@permitzip/bim-kernel";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { prepareIssueVariants } from "../src/issue-variants";

const id = asElementId;
const meta = (key: string) => ({ id: id(key), version: 1, authoredRev: {} });
const documents = { level: "project", zone: "documents", discipline: "architecture" } as const;
const geometry = { level: "Level 1", zone: "default", discipline: "architecture" } as const;
const sheet = (key: string, number: string): Sheet => ({ ...meta(key), kind: "sheet", number, title: "Native private title",
  props: { titleBlock: "ansi_b_mutinybim", fields: { project_name: "PRIVATE-NATIVE-TITLE-FIELD" } }, viewIds: key === "source-sheet" ? [id("source-plan")] : [], partition: documents });
const view: ViewElement = { ...meta("source-plan"), kind: "view", name: "Original private view name", viewType: "floor_plan", partition: documents,
  cropMin: { x: 0, y: 0 }, cropMax: { x: 6200, y: 4500 }, props: { level: "Level 1", scale: 48, hiddenElementIds: ["private-wall"] } };
const vp: Viewport = { ...meta("source-viewport"), kind: "viewport", sheetId: id("source-sheet"), viewId: view.id, partition: documents,
  center: { x: 170, y: 142 }, size: { x: 6200 / 48, y: 4500 / 48 }, scale: 48 };
const wall = (key: string, y: number): Wall => ({ ...meta(key), kind: "wall", partition: geometry, wallType: "synthetic",
  height: 3000, thickness: 160, start: { x: 700, y }, end: { x: 5300, y }, values: { internal: "PRIVATE-PARAMETER" } });
const note = (key: string, owner: string, y: number, words: string): DrawingItem => ({ ...meta(key), kind: "drawing_item", shape: "text",
  ownerId: id(owner), partition: documents, points: [{ x: 28, y }], textSize: 5,
  note: { space: "paper", box: { width: 290, height: null, rotation: 0 }, paragraphs: [{ runs: [{ text: words }] }], lineSpacing: 1 } });
function fixture(): ModelState {
  const elements: BimElement[] = [
    { ...meta("L1"), kind: "level", name: "Level 1", elevationMm: 0 },
    sheet("source-sheet", "A-101"), sheet("appendix", "A-901"), view, vp, wall("common-wall", 700), wall("private-wall", 3300),
    note("common-note", "source-sheet", 32, "COMMON SYNTHETIC NOTE"),
    note("private-note", "source-sheet", 45, "OWNER-ONLY SYNTHETIC NOTE"),
    note("appendix-note", "appendix", 32, "SYNTHETIC OWNER APPENDIX"),
  ];
  return { modelId: "source-private-model-id", revision: asRevision(14), settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(elements.map((row) => [row.id, row])), connections: [] };
}

const selections: readonly [IssueVariantSelection, IssueVariantSelection] = [
  { id: "owner", name: "Owner preview", projectLabel: "Sample building", monochrome: false, sheets: [
    { sheetId: "source-sheet", number: "A-101", title: "Owner plan", views: [{ viewportId: "source-viewport", title: "Plan", wallIds: ["common-wall", "private-wall"] }], noteIds: ["common-note", "private-note"] },
    { sheetId: "appendix", number: "A-901", title: "Owner appendix", views: [], noteIds: ["appendix-note"] },
  ] },
  { id: "submission", name: "Submission preview", projectLabel: "Sample building", monochrome: true, sheets: [
    { sheetId: "source-sheet", number: "A-101", title: "Submission plan", views: [{ viewportId: "source-viewport", title: "Plan", wallIds: ["common-wall"] }], noteIds: ["common-note"] },
  ] },
];

function pageOperators(pdf: PDFDocument, page: number): string {
  const contents = pdf.getPage(page).node.Contents();
  if (contents instanceof PDFArray) return contents.asArray().map((ref) => {
    const raw = pdf.context.lookup(ref);
    if (!(raw instanceof PDFRawStream)) throw new Error("expected page content stream");
    return new TextDecoder().decode(decodePDFRawStream(raw).decode());
  }).join("\n");
  if (!(contents instanceof PDFRawStream)) throw new Error("expected page content stream");
  return new TextDecoder().decode(decodePDFRawStream(contents).decode());
}

it("makes correct exact independent PDF receipts and strips unselected content before rendering", async () => {
  const model = fixture();
  const pin = issueVariantSnapshotPin(model);
  const [owner, submission] = await prepareIssueVariants(model, pin, selections);
  expect(owner!.receipt.snapshot).toEqual({ digest: pin, revision: 14 });
  expect(submission!.receipt.snapshot).toEqual(owner!.receipt.snapshot);
  expect(owner!.receipt.pages.map((p) => p.number)).toEqual(["A-101", "A-901"]);
  expect(submission!.receipt.pages.map((p) => p.number)).toEqual(["A-101"]);
  expect(owner!.receipt.options.monochrome).toBe(false);
  expect(submission!.receipt.options.monochrome).toBe(true);
  expect(submission!.receiptDigest).not.toBe(owner!.receiptDigest);
  const op = await PDFDocument.load(owner!.pdf, { updateMetadata: false });
  const sp = await PDFDocument.load(submission!.pdf, { updateMetadata: false });
  expect(op.getPageCount()).toBe(2);
  expect(sp.getPageCount()).toBe(1);
  expect(sp.getTitle()).toBe("Submission preview");
  expect(sp.getKeywords()).toContain("sheets:A-101");
  expect(sp.getKeywords()).not.toContain("A-901");
  expect(sp.catalog.get(PDFName.of("Names"))).toBeUndefined();
  expect(sp.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
  expect(new TextDecoder().decode(submission!.receiptBytes)).not.toMatch(/PRIVATE|appendix|source-private-model-id|ownerOnly|private-wall/);

  // The actual painted page operators, not a visibility flag or text search in compressed bytes.
  const changed: ModelState = { ...model, elements: { ...model.elements,
    "private-wall": wall("private-wall", 3900), "private-note": note("private-note", "source-sheet", 45, "ALTERED OWNER-ONLY TEXT"),
    "appendix-note": note("appendix-note", "appendix", 32, "ALTERED SYNTHETIC OWNER APPENDIX") } };
  const [changedOwner, changedSubmission] = await prepareIssueVariants(changed, issueVariantSnapshotPin(changed), selections);
  const oc = await PDFDocument.load(changedOwner!.pdf, { updateMetadata: false });
  const sc = await PDFDocument.load(changedSubmission!.pdf, { updateMetadata: false });
  expect(pageOperators(oc, 0)).not.toEqual(pageOperators(op, 0));
  expect(pageOperators(oc, 1)).not.toEqual(pageOperators(op, 1));
  expect(pageOperators(sc, 0)).toEqual(pageOperators(sp, 0));
  expect(changedSubmission!.receipt.pages).toEqual(submission!.receipt.pages);
  // Remove only the intentionally public source fingerprint and compare the entire serialized file, across all streams/resources.
  for (const pdf of [sp, sc]) pdf.setKeywords(["sheets:A-101"]);
  expect(await sc.save({ useObjectStreams: false })).toEqual(await sp.save({ useObjectStreams: false }));
});

it("refuses a stale snapshot and an unreviewable variant before generating any bytes", async () => {
  const model = fixture();
  const pin = issueVariantSnapshotPin(model);
  await expect(prepareIssueVariants({ ...model, revision: asRevision(15) }, pin, selections)).rejects.toThrow(/no longer matches/);
  const [owner, submission] = selections;
  await expect(prepareIssueVariants(model, pin, [owner, { ...submission, name: owner.name.toUpperCase() }])).rejects.toThrow(/distinct public ids and names/);
  expect(() => projectIssueVariant(model, { ...submission, sheets: [] })).toThrow(/at least one sheet/);
  expect(() => projectIssueVariant(model, { ...submission, sheets: [{ ...submission.sheets[0]!, noteIds: ["appendix-note"] }] })).toThrow(/different source sheet/);
  const linked: ModelState = { ...model, elements: { ...model.elements, [view.id]: { ...view, props: { ...view.props, references: { annex: { visible: true, halftone: false } } } } } };
  await expect(prepareIssueVariants(linked, issueVariantSnapshotPin(linked), [owner, submission])).rejects.toThrow(/templates|links/i);
  const reduced = projectIssueVariant(model, submission);
  expect(Object.values(reduced.pages[0]!.model.elements).filter((el) => el.kind === "wall")).toHaveLength(1);
  expect(JSON.stringify(reduced)).not.toMatch(/OWNER-ONLY|PRIVATE-PARAMETER|original private view|PRIVATE-NATIVE-TITLE-FIELD/i);
});

it("projects validated wall recesses with synthetic IDs, renders the notch in PDF/SVG, and strips private recess data", async () => {
  const model = fixture();
  const baseOwner = projectIssueVariant(model, selections[0]);
  const baseSubmission = projectIssueVariant(model, selections[1]);
  const cuts = [
    { id: "PRIVATE-VAULT-RECESS", kind: "recess", face: "left", fromMm: 800, toMm: 2000, bottomMm: 0, topMm: 2200, depthMm: 80, secretNote: "INTERNAL-SAFE-NOTE" },
    { id: "PRIVATE-CHASE-RECESS", kind: "recess", face: "right", fromMm: 2400, toMm: 3600, bottomMm: 600, topMm: 2100, depthMm: 60 },
  ] as unknown as readonly WallRecess[];
  const recessed: ModelState = { ...model, elements: { ...model.elements, "private-wall": { ...wall("private-wall", 3300), cuts } } };
  const ownerProjected = projectIssueVariant(recessed, selections[0]);
  const submissionProjected = projectIssueVariant(recessed, selections[1]);

  // Projected walls keep only allowlisted geometric recess fields with synthetic IDs; zero source metadata leaks.
  const projectedWalls = Object.values(ownerProjected.pages[0]!.model.elements).filter((el): el is Wall => el.kind === "wall");
  expect(projectedWalls).toHaveLength(2);
  const plainProjected = projectedWalls.find((w) => !w.cuts);
  const recessedProjected = projectedWalls.find((w) => w.cuts);
  expect(plainProjected).toBeDefined();
  expect(recessedProjected?.cuts).toEqual([
    { id: `${recessedProjected!.id}-recess-1`, kind: "recess", face: "left", fromMm: 800, toMm: 2000, bottomMm: 0, topMm: 2200, depthMm: 80 },
    { id: `${recessedProjected!.id}-recess-2`, kind: "recess", face: "right", fromMm: 2400, toMm: 3600, bottomMm: 600, topMm: 2100, depthMm: 60 },
  ]);
  expect(JSON.stringify(ownerProjected)).not.toMatch(/PRIVATE-VAULT-RECESS|PRIVATE-CHASE-RECESS|INTERNAL-SAFE-NOTE|secretNote|private-wall|PRIVATE-PARAMETER/);

  // Plan scene & SVG reflect the recess notch on Owner page 1 while Submission stays byte-identical.
  expect(ownerProjected.plan.sheets[0]!.appearanceDigest).not.toBe(baseOwner.plan.sheets[0]!.appearanceDigest);
  expect(submissionProjected.plan.sheets[0]!.appearanceDigest).toBe(baseSubmission.plan.sheets[0]!.appearanceDigest);
  const baseSvg = sceneToSvg(buildSheetSceneFor(baseOwner.pages[0]!.model, baseOwner.pages[0]!.sheetId, { projectName: "Sample building" }));
  const recessedSvg = sceneToSvg(buildSheetSceneFor(ownerProjected.pages[0]!.model, ownerProjected.pages[0]!.sheetId, { projectName: "Sample building" }));
  expect(recessedSvg).not.toBe(baseSvg);
  expect(recessedSvg).not.toMatch(/PRIVATE-VAULT-RECESS|PRIVATE-CHASE-RECESS|INTERNAL-SAFE-NOTE|private-wall/);

  // End-to-end PDF preparation draws the notched wall on Owner PDF and leaves Submission PDF identical.
  const [baseOwnerPdf, baseSubPdf] = await prepareIssueVariants(model, issueVariantSnapshotPin(model), selections);
  const [recOwnerPdf, recSubPdf] = await prepareIssueVariants(recessed, issueVariantSnapshotPin(recessed), selections);
  const [opBase, opRec, spBase, spRec] = await Promise.all([
    PDFDocument.load(baseOwnerPdf!.pdf, { updateMetadata: false }),
    PDFDocument.load(recOwnerPdf!.pdf, { updateMetadata: false }),
    PDFDocument.load(baseSubPdf!.pdf, { updateMetadata: false }),
    PDFDocument.load(recSubPdf!.pdf, { updateMetadata: false }),
  ]);
  expect(pageOperators(opRec, 0)).not.toEqual(pageOperators(opBase, 0));
  expect(pageOperators(spRec, 0)).toEqual(pageOperators(spBase, 0));
  expect(new TextDecoder().decode(recOwnerPdf!.receiptBytes)).not.toMatch(/PRIVATE-VAULT-RECESS|PRIVATE-CHASE-RECESS|INTERNAL-SAFE-NOTE|private-wall/);
});

it("keeps failing closed on unreadable, unknown, or unfit wall cuts while allowing framed walls without cut recesses", () => {
  const model = fixture();
  const validCut = { id: "r", kind: "recess", face: "left", fromMm: 100, toMm: 600, bottomMm: 0, topMm: 1000, depthMm: 50 } as const;
  const stored = (more: object) => ({ ...model, elements: { ...model.elements, "private-wall": { ...wall("private-wall", 3300), ...more } } }) as ModelState;

  // Framed / curtain wall cuts no recess in the source model, so projecting omits cuts without refusing.
  const framed = projectIssueVariant(stored({ cuts: [validCut], values: { "architecture.wall_function": "CURTAIN" } }), selections[0]);
  expect(Object.values(framed.pages[0]!.model.elements).filter((el): el is Wall => el.kind === "wall").every((w) => w.cuts === undefined)).toBe(true);

  // Unreadable cuts and unknown kinds still fail closed.
  expect(() => projectIssueVariant(stored({ cuts: [{ id: "g", kind: "groove" }] }), selections[0])).toThrow("can't be read");
  expect(() => projectIssueVariant(stored({ cuts: {} }), selections[0])).toThrow("can't be read");
  expect(() => projectIssueVariant(stored({ cuts: [{ id: "r", kind: "recess", face: "left", fromMm: 100, toMm: 600, bottomMm: 0, topMm: 1000 }] }), selections[0])).toThrow("can't be read");
  // Unselected wall with unreadable cut does not block Submission.
  expect(() => projectIssueVariant(stored({ cuts: [{ id: "g", kind: "groove" }] }), selections[1])).not.toThrow();

  // Out-of-bounds, too-shallow, too-deep, and overlapping recesses fail closed.
  expect(() => projectIssueVariant(stored({ cuts: [{ ...validCut, fromMm: -100 }] }), selections[0])).toThrow(/does not fit cleanly/);
  expect(() => projectIssueVariant(stored({ cuts: [{ ...validCut, fromMm: 5000, toMm: 5500 }] }), selections[0])).toThrow(/does not fit cleanly/);
  expect(() => projectIssueVariant(stored({ cuts: [{ ...validCut, depthMm: 4 }] }), selections[0])).toThrow(/does not fit cleanly/);
  expect(() => projectIssueVariant(stored({ cuts: [{ ...validCut, depthMm: 158 }] }), selections[0])).toThrow(/does not fit cleanly/);
  expect(() => projectIssueVariant(stored({ cuts: [validCut, { ...validCut, id: "r2", fromMm: 400, toMm: 900 }] }), selections[0])).toThrow(/does not fit cleanly/);
});
