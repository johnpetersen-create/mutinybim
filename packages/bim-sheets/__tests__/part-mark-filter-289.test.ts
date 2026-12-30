/**
 * @jest-environment node
 *
 * A plan marks only the parts of the disciplines or categories it names
 * (`ViewProps.partMarkFilter`). The others still draw. The printed SVG, the
 * PDF and the marks a person can pick in the editor all agree.
 */
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  commandSchema,
  exampleFloorDrain,
  exampleRooftopUnit,
  frameForViewport,
  planAutoPartMarks,
  planCommit,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type ModelState,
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

function sheet(): ModelState {
  let m: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = ok(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = ok(m, { type: "place_part", partId: "drain", typeId: "t.drain", partType: exampleFloorDrain(), levelId: "L1", discipline: "plumbing", position: { x: 5 * FT, y: 5 * FT }, mark: "FD-1" });
  m = ok(m, { type: "place_part", partId: "rtu", typeId: "t.rtu", partType: exampleRooftopUnit(), levelId: "L1", discipline: "mechanical", position: { x: 25 * FT, y: 5 * FT }, mark: "RTU-1" });
  const crop = { min: { x: -5 * FT, y: -10 * FT }, max: { x: 45 * FT, y: 20 * FT } };
  for (const id of ["plan", "other"]) m = ok(m, { type: "create_view", viewId: id, name: id, viewType: "floor_plan", crop, props: { level: "L1" } });
  m = ok(m, { type: "create_sheet", sheetId: "s", number: "P-101", name: "Plan" });
  return ok(m, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "plan", center: { x: 300, y: 250 } });
}

const MARKS = ["FD-1", "RTU-1"];
const filter = (m: ModelState, partMarkFilter: NonNullable<ViewElement["props"]>["partMarkFilter"] | null) =>
  ok(m, { type: "set_view_properties", viewId: "plan", props: { partMarkFilter } } as Command);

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

it("marks every part when a view names no filter", async () => {
  expect(await printed(sheet())).toEqual(MARKS);
});

it.each([
  [{ disciplines: ["plumbing"] }, ["FD-1"]],
  [{ disciplines: ["mechanical", "plumbing"] }, MARKS],
  [{ categories: ["mep.mechanical_equipment"] }, ["RTU-1"]],
  [{ categories: ["equipment"] }, MARKS],
  [{ disciplines: ["plumbing"], categories: ["mep.mechanical_equipment"] }, []],
])("%j marks %j in the SVG, the PDF and the editor's picks", async (f, marks) => {
  expect(await printed(filter(sheet(), f as never))).toEqual(marks);
});

it("still draws the parts it leaves unmarked", () => {
  const lines = (m: ModelState) => buildSheetSceneFor(m, "s", { projectName: "P" }).primitives.filter((p) => p.kind === "line");
  const m = sheet();
  // Neither part is marked, as when the view hides part marks altogether; every line of both parts stays.
  const unmarked = ok(m, { type: "set_view_properties", viewId: "plan", props: { hideDrafting: ["part_marks"] } } as Command);
  expect(lines(filter(m, { disciplines: ["electrical"] }))).toEqual(lines(unmarked));
});

it("keeps a placed tag on a part it leaves unmarked", () => {
  let m = filter(sheet(), { disciplines: ["plumbing"] });
  m = ok(m, { type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [{ x: 25 * FT, y: 12 * FT }], tag: { elementId: "rtu", template: "auto", leader: false } });
  expect(inSvg(buildSheetSceneFor(m, "s", { projectName: "P" }))).toEqual(MARKS);
});

it("changes only its own view, and null marks every part again", async () => {
  const m = filter(sheet(), { disciplines: ["plumbing"] });
  expect(pickable(m, "other")).toEqual(MARKS);
  const back = filter(m, null);
  expect((back.elements.plan as ViewElement).props).not.toHaveProperty("partMarkFilter");
  expect(await printed(back)).toEqual(MARKS);
});

it("comes from a view template that locks annotations", async () => {
  let m = ok(sheet(), { type: "create_view_template", viewTemplateId: "t", name: "Plumbing", locks: ["annotations"], props: { partMarkFilter: { disciplines: ["plumbing"] } } } as Command);
  m = ok(m, { type: "set_view_properties", viewId: "plan", props: { viewTemplateId: "t" } } as Command);
  expect(await printed(m)).toEqual(["FD-1"]);
});

it("rejects a misspelled filter key even when the other criterion is valid", () => {
  const parse = (partMarkFilter: unknown) => commandSchema.safeParse({ type: "set_view_properties", viewId: "plan", props: { partMarkFilter } });
  const disciplines = ["plumbing"];
  const categories = ["equipment"];
  expect(parse({ disciplines, categories }).success).toBe(true);
  expect(parse({ discipline: disciplines, categories }).success).toBe(false);
  expect(parse({ disciplines, category: categories }).success).toBe(false);
});

it("refuses a filter that names nothing, and one an older server can't store", () => {
  expect(commandSchema.safeParse({ type: "set_view_properties", viewId: "plan", props: { partMarkFilter: {} } }).success).toBe(false);
  const old = plan(sheet(), { type: "set_view_properties", viewId: "plan", props: { partMarkFilter: { disciplines: ["plumbing"] } } } as Command, false);
  expect(old.ok ? "" : old.error.message).toMatch(/part mark filter can't be saved/);
});
