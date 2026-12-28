/**
 * @jest-environment node
 *
 * A sheet's drawing is kept across edits that don't reach it, with a rule that says which edits do. The rule is made
 * while reading the model, and must not keep that model: every edit makes a new one, and the old one holds every index
 * built from it.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import * as kernel from "../src";
import { buildSheetSceneFor, type BimElement, type ModelState } from "../src";
import { carryRevision } from "../src/revision-carry";
import { commit, FT, rect } from "./c7c-fixtures";

type Raw = { readonly type: string } & Record<string, unknown>;

const crop = { min: { x: -5 * FT, y: -5 * FT }, max: { x: 60 * FT, y: 40 * FT } };
const list = {
  name: "Sheets", source: { kind: "classes", classes: ["doc.sheet"], includeSubclasses: true }, columns: [{ id: "number", kind: "field", path: "number", heading: "NUMBER" }],
  filters: [], sort: [], groups: [], grandTotals: false, itemize: true, display: { textSizeMm: 2.5, emptyText: "NONE" }, presentation: { kind: "list" },
};

/** One sheet of each sort, and one more whose note is edited. */
function set(): ModelState {
  let m: ModelState = { modelId: "sheet-memory", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS };
  const add = (c: Raw) => (m = commit(m, c));
  add({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  add({ type: "create_space", spaces: [{ spaceId: "hall", number: "100", name: "Hall", levelId: "lvl-1", outline: rect(0, 0, 40 * FT, 30 * FT) }] });
  add({ type: "place_part", partId: "fd-1", typeId: "test.drain", partType: kernel.exampleFloorDrain(), levelId: "lvl-1", discipline: "plumbing", position: { x: 10 * FT, y: 8 * FT }, mark: "FD-1" });
  const section = { start: { x: 20 * FT, y: -2 * FT }, end: { x: 20 * FT, y: 32 * FT }, direction: 1, depthMm: 60 * FT };
  const views: Record<string, Raw | null> = {
    plan: { type: "create_view", viewId: "v-plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 96 }, crop },
    section: { type: "create_view", viewId: "v-section", name: "Section", viewType: "section", props: { scale: 96, section }, crop },
    schedule: { type: "create_view", viewId: "v-schedule", name: "Sheets", viewType: "schedule", props: { scheduleV2: list } },
    block: null,
    other: null,
  };
  for (const [name, view] of Object.entries(views)) {
    add({ type: "create_sheet", sheetId: name, number: name.toUpperCase(), name });
    if (!view) continue;
    add(view);
    add({ type: "place_viewport", viewportId: `vp-${name}`, sheetId: name, viewId: `v-${name}`, center: { x: 300, y: 300 } });
  }
  add({ type: "add_drawing_item", itemId: "t-1", ownerId: "v-plan", shape: "tag", points: [{ x: 15 * FT, y: 8 * FT }], tag: { elementId: "fd-1", template: "mark", leader: false } });
  add({ type: "add_field_block", itemId: "b-1", sheetId: "block", at: { x: 40, y: 60 }, block: { template: "{mark}", subjectId: "fd-1" } });
  add({ type: "add_drawing_item", itemId: "n-1", ownerId: "other", shape: "text", points: [{ x: 60, y: 60 }], text: "First note", textSize: 2.5 });
  return m;
}

const model = set();
const drawn = (m: ModelState, sheetId: string) => buildSheetSceneFor(m, sheetId, { projectName: "Test" });

it.each(["plan", "section", "schedule", "block"])("keeps the drawing of a %s sheet, not the model it was drawn from", async (sheetId) => {
  setFlagsFromString("--expose_gc");
  const collect = runInNewContext("gc") as () => void;
  const start = () => {
    const first = { ...model, elements: { ...model.elements } };
    const before = drawn(first, sheetId).primitives;
    const elements = { ...first.elements, "n-1": { ...first.elements["n-1"], text: "Second note" } as BimElement };
    carryRevision(first.elements, elements, ["n-1"]);
    return { was: new WeakRef(first.elements), next: { ...first, elements }, before };
  };
  const { was, next, before } = start();
  // Some indexes keep the last model they were asked about.
  drawn({ ...model, elements: { ...model.elements } }, sheetId);
  // Reading a weak reference holds what it names until the turn ends, so each try is a turn of its own.
  for (let i = 0; i < 20 && was.deref(); i++) {
    await new Promise((done) => setTimeout(done, 0));
    collect();
  }
  expect(was.deref() === undefined).toBe(true);
  expect(drawn(next, sheetId).primitives).toBe(before);
});
