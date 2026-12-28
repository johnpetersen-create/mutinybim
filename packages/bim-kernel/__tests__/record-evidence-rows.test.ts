/** @jest-environment node */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { asRevision, DEFAULT_SETTINGS, evidenceOfRecord, recordEvidenceRows, type BimElement, type DocumentEvidenceAnchor, type ModelState } from "../src";
import { Log } from "./a13a-fixtures";

const fixtures = path.resolve(__dirname, "../../bim-script/examples/fixtures");
const page: DocumentEvidenceAnchor = {
  assetRef: "g19-synthetic-drawing.pdf", digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35", reading: "direct",
  locator: { kind: "pdf_page", page: 2 },
};
const SCHEDULE_DIGEST = "sha384:b5f91f51b4a9d1876c6d4c4bd533a36d0867304719b26ea4eba3a532ffd22020c202a2bbb38f45506b0847a9b98dae2f";
const cell = (range: string): DocumentEvidenceAnchor => ({
  assetRef: "g19-synthetic-clearance-schedule.csv", digest: SCHEDULE_DIGEST, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range },
});
const decision = {
  type: "record_determination", determinationId: "det-clearance", subject: { kind: "model" }, key: "demo.clearance", value: 950, unit: "mm",
  inputs: [
    { key: "instrument", value: "IBC" },
    { key: "drawing.clearance", value: 950, unit: "mm", evidence: page },
    { key: "schedule.clearance", value: 900, unit: "mm", evidence: cell("B2") },
    { key: "schedule.clearance", value: 925, unit: "mm", evidence: cell("$b$3") },
    { key: "drawing.clearance_again", value: 950, unit: "mm", evidence: page },
  ],
  evidence: [page],
  reasoning: "Synthetic: kept both schedule cells.", decidedBy: "Synthetic reviewer", confidence: "medium",
};

function seeded(): Log {
  const m = new Log({ modelId: "record-evidence-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok(decision);
  return m;
}

test("the new schedule fixture is the exact file its SHA-384 pin names, and it disagrees with itself", () => {
  const bytes = readFileSync(path.join(fixtures, "g19-synthetic-clearance-schedule.csv"));
  expect(`sha384:${createHash("sha384").update(bytes).digest("hex")}`).toBe(SCHEDULE_DIGEST);
  expect(bytes.toString("utf8").split("\n").slice(1, 3).map((line) => line.split(",")[1])).toEqual(["900", "925"]);
});

test("every citation in record order, each beside the value it supports; competing cells and repeats stay apart", () => {
  const list = recordEvidenceRows(seeded().head, "det-clearance");
  expect(list).toMatchObject({ recordId: "det-clearance", kind: "determination", version: 1, status: "recorded", unreadable: 0, sourceBytes: "not_opened" });
  expect(list.rows.map((r) => [r.n, r.from, r.inputKey, r.supports, r.where, r.digest])).toEqual([
    [1, "input", "drawing.clearance", "drawing.clearance = 950 mm", "Page 2", page.digest],
    [2, "input", "schedule.clearance", "schedule.clearance = 900 mm", "Clearances!B2", SCHEDULE_DIGEST],
    [3, "input", "schedule.clearance", "schedule.clearance = 925 mm", "Clearances!B3", SCHEDULE_DIGEST],
    [4, "input", "drawing.clearance_again", "drawing.clearance_again = 950 mm", "Page 2", page.digest],
    [5, "record", undefined, "demo.clearance = 950 mm", "Page 2", page.digest],
  ]);
  expect(list.rows[2]?.locator).toEqual({ kind: "worksheet_cells", sheet: "Clearances", range: "B3" });
});

test("a superseded decision still lists what it cited, with its status", () => {
  const m = seeded();
  m.ok({
    type: "supersede_determination", determinationId: "det-clearance", newDeterminationId: "det-clearance-2", value: 925, unit: "mm",
    inputs: [{ key: "schedule.clearance", value: 925, unit: "mm", evidence: cell("B3") }],
    reasoning: "Synthetic: took the later schedule row.", decidedBy: "Synthetic reviewer", confidence: "medium",
  });
  expect(recordEvidenceRows(m.head, "det-clearance")).toMatchObject({ status: "superseded", rows: { length: 5 } });
  expect(recordEvidenceRows(m.head, "det-clearance-2").rows.map((r) => r.supports)).toEqual(["schedule.clearance = 925 mm"]);
});

test("a record that is not a decision lists its own evidence, with nothing to support", () => {
  const question = { id: "q-1", kind: "question", version: 3, number: "RFI-1", status: "open", evidence: [cell("B2"), { assetRef: "not a ref!" }] } as unknown as BimElement;
  const model: ModelState = { ...seeded().head, elements: { ...seeded().head.elements, "q-1": question } };
  const list = recordEvidenceRows(model, "q-1");
  expect(list).toMatchObject({ kind: "question", version: 3, status: "open", unreadable: 1 });
  expect(list.rows).toEqual([{ n: 1, from: "record", assetRef: "g19-synthetic-clearance-schedule.csv", digest: SCHEDULE_DIGEST, reading: "direct", where: "Clearances!B2", locator: cell("B2").locator }]);
});

test("an unknown or deleted id is refused, not answered with an empty list; so is an element that is not a record", () => {
  const head = seeded().head;
  expect(() => recordEvidenceRows(head, "no-such-record")).toThrow('No record "no-such-record"');
  const { "det-clearance": _gone, ...rest } = head.elements;
  expect(() => recordEvidenceRows({ ...head, elements: rest }, "det-clearance")).toThrow("may have been deleted");
  const level = { id: "lvl-1", kind: "level", version: 1, name: "Level 1", elevation: 0 } as unknown as BimElement;
  expect(() => recordEvidenceRows({ ...head, elements: { ...head.elements, "lvl-1": level } }, "lvl-1")).toThrow("is a level, not a record that can cite a document");
});

test("citations retain close measurements, and the storybook still starts with the record and merges repeats", () => {
  const m = seeded();
  m.ok({
    ...decision, determinationId: "close", key: "demo.close", value: 925.012,
    inputs: [
      { key: "schedule.clearance", value: 924.96, unit: "mm", evidence: cell("B2") },
      { key: "schedule.clearance", value: 925.04, unit: "mm", evidence: cell("B3") },
      { key: "page", value: 925.012, unit: "mm", evidence: page },
    ],
  });
  expect(recordEvidenceRows(m.head, "close").rows.map((row) => row.supports)).toEqual([
    "schedule.clearance = 924.96 mm", "schedule.clearance = 925.04 mm", "page = 925.012 mm", "demo.close = 925.012 mm",
  ]);
  const el = m.head.elements.close;
  if (!el) throw new Error("Expected the saved decision");
  expect(evidenceOfRecord(el)).toEqual([page, cell("B2"), cell("B3")]);
});

test("a property of the element map and a removed record cannot expose evidence", () => {
  const model = seeded().head;
  const removed = { ...model.elements["det-clearance"], deleted: true } as BimElement;
  const head = { ...model, elements: { "det-clearance": removed } };
  for (const id of ["det-clearance", "constructor", "__proto__"]) {
    expect(() => recordEvidenceRows(head, id)).toThrow(`No record "${id}"`);
  }
});
