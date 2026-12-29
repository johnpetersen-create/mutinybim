/**
 * @jest-environment node
 *
 * A part with no mark of its own prints its type's mark, unless the view turns
 * that off (`ViewProps.typeMarkFallback: false`). A part's own mark and a
 * placed tag still print. The printed SVG, the PDF and the marks a person can
 * pick in the editor all agree.
 */
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  exampleFloorDrain,
  exampleRooftopUnit,
  frameForViewport,
  planAutoPartMarks,
  planCommit,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type SheetScene,
  type ViewElement,
  type Viewport,
} from "@permitzip/bim-kernel";
import { renderSheetPdf } from "../src/pdf";

const FT = 304.8;
let seq = 0;
function plan(head: ModelState, command: Command, reads = true) {
  seq += 1;
  return withUpgradePolicy(
    () => reads,
    () => planCommit(head, [], { idempotencyKey: `k-${seq}`, baseRevision: head.revision, actor: { id: "a", name: "A", kind: "human" }, command, clientSessionId: "t" }, () => "2026-12-29T00:00:00.000Z", []),
  );
}
function ok(head: ModelState, command: Command): ModelState {
  const d = plan(head, command);
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
  return d.model;
}

const typeMarked = (type: PartTypeDefinition, typeMark: string): PartTypeDefinition => ({ ...type, typeMark });

/** A drain with no mark of its own (its type's is FD) and a rooftop unit marked RTU-1 (its type's is AH). */
function sheet(): ModelState {
  let m: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = ok(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = ok(m, { type: "place_part", partId: "drain", typeId: "t.drain", partType: typeMarked(exampleFloorDrain(), "FD"), levelId: "L1", discipline: "plumbing", position: { x: 5 * FT, y: 5 * FT } });
  m = ok(m, { type: "place_part", partId: "rtu", typeId: "t.rtu", partType: typeMarked(exampleRooftopUnit(), "AH"), levelId: "L1", discipline: "mechanical", position: { x: 25 * FT, y: 5 * FT }, mark: "RTU-1" });
  const crop = { min: { x: -5 * FT, y: -10 * FT }, max: { x: 45 * FT, y: 20 * FT } };
  for (const id of ["plan", "other"]) m = ok(m, { type: "create_view", viewId: id, name: id, viewType: "floor_plan", crop, props: { level: "L1" } });
  m = ok(m, { type: "create_sheet", sheetId: "s", number: "P-101", name: "Plan" });
  return ok(m, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "plan", center: { x: 300, y: 250 } });
}

const MARKS = ["AH", "FD", "RTU-1"];
const fallback = (m: ModelState, typeMarkFallback: boolean) => ok(m, { type: "set_view_properties", viewId: "plan", props: { typeMarkFallback } });

/** The marks in the drawing itself: a viewport's own words, not the sheet's schedules. */
const inSvg = (scene: SheetScene) => { const svg = sceneToSvg(scene); return MARKS.filter((w) => svg.includes(`>${w}<`)); };
async function inPdf(scene: SheetScene): Promise<string[]> {
  const doc = await PDFDocument.load((await renderSheetPdf(scene, { title: "P-101", modelRevision: 1, snapshotSha256: "t", renderer: "test" })).bytes);
  const contents = doc.getPage(0).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  const words = streams.flatMap((s) => (s instanceof PDFRawStream ? [new TextDecoder().decode(decodePDFRawStream(s).decode())] : []))
    .flatMap((t) => [...t.matchAll(/<([0-9A-Fa-f]*)> Tj/g)].map((x) => Buffer.from(x[1] ?? "", "hex").toString("latin1")));
  return MARKS.filter((w) => words.includes(w));
}
const pickable = (m: ModelState, id = "plan") => {
  const view = m.elements[id] as ViewElement;
  return planAutoPartMarks(m, view, frameForViewport(m, m.elements.vp as Viewport, view)).map((h) => h.text).filter((t) => MARKS.includes(t)).sort();
};
async function printed(m: ModelState): Promise<string[]> {
  const scene = buildSheetSceneFor(m, "s", { projectName: "P" });
  const svg = inSvg(scene);
  expect(await inPdf(scene)).toEqual(svg);
  expect(pickable(m)).toEqual(svg);
  return svg;
}

it("prints the type mark on a part with no mark of its own, as before", async () => {
  expect(await printed(sheet())).toEqual(["FD", "RTU-1"]);
  expect(await printed(fallback(sheet(), true))).toEqual(["FD", "RTU-1"]);
});

it("leaves a blank mark blank when the view turns the fallback off, and keeps the part's own mark", async () => {
  expect(await printed(fallback(sheet(), false))).toEqual(["RTU-1"]);
});

it("follows a mark cleared to blank", async () => {
  const m = ok(fallback(sheet(), false), { type: "set_parameters", id: "rtu", scope: "instance", mark: "" });
  expect(await printed(m)).toEqual([]);
  expect(await printed(fallback(m, true))).toEqual(["AH", "FD"]);
});

it("still draws the part it leaves unmarked", () => {
  const lines = (m: ModelState) => buildSheetSceneFor(m, "s", { projectName: "P" }).primitives.filter((p) => p.kind === "line");
  const m = ok(sheet(), { type: "set_parameters", id: "rtu", scope: "instance", mark: "" });
  const unmarked = ok(m, { type: "set_view_properties", viewId: "plan", props: { hideDrafting: ["part_marks"] } } as Command);
  expect(lines(fallback(m, false))).toEqual(lines(unmarked));
});

it("keeps a placed tag, which says the type mark because someone asked for it", () => {
  const m = ok(fallback(sheet(), false), { type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 5 * FT, y: 12 * FT }], tag: { elementId: "drain", template: "auto", leader: false } });
  expect(inSvg(buildSheetSceneFor(m, "s", { projectName: "P" }))).toEqual(["FD", "RTU-1"]);
});

it("changes only its own view", () => {
  expect(pickable(fallback(sheet(), false), "other")).toEqual(["FD", "RTU-1"]);
});

it("comes from a view template that locks annotations", async () => {
  let m = ok(sheet(), { type: "create_view_template", viewTemplateId: "t", name: "Plumbing", locks: ["annotations"], props: { typeMarkFallback: false } } as Command);
  m = ok(m, { type: "set_view_properties", viewId: "plan", props: { viewTemplateId: "t" } } as Command);
  expect(await printed(m)).toEqual(["RTU-1"]);
});

it("isn't saved where an older server can't store it", () => {
  const old = plan(sheet(), { type: "set_view_properties", viewId: "plan", props: { typeMarkFallback: false } }, false);
  expect(old.ok ? "" : old.error.message).toMatch(/type mark fallback can't be saved/);
});
