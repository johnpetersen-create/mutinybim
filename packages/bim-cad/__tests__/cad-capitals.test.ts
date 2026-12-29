/** @jest-environment node */
/** Text, notes and dimensions reach a CAD file in the capitals the sheet prints. */
import { withUpgradePolicy, asRevision, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { Dimension, DxfReader, MText, TextEntity, type Entity } from "@node-projects/acad-ts";
import { exportDxf } from "../src";

function model(): ModelState {
  let m: ModelState = { modelId: "capitals", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of [
    { type: "set_print_capitals", capitals: true },
    { type: "create_view", viewId: "v", name: "Typical detail", viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 2000, y: 2000 } }, props: { scale: 10 } },
    { type: "create_text_note", itemId: "n", ownerId: "v", at: { x: 200, y: 1800 }, width: 60, paragraphs: [{ runs: [{ text: "Seal all joints" }] }, { runs: [{ text: "Trip 30 mA, not 30 MA" }] }, { runs: [{ text: "Pressure 760 mmHg or 29.92 inHg" }] }, { runs: [{ text: "m/s" }] }, { runs: [{ text: "Velocity (m/s)" }] }, { runs: [{ text: "5 m/s" }] }, { runs: [{ text: "m-101" }] }, { runs: [{ text: "Set at 5 m", bold: true }, { text: "W" }] }] },
    { type: "add_drawing_item", itemId: "d", ownerId: "v", shape: "dimension", points: [{ x: 200, y: 500 }, { x: 1200, y: 500 }], dim: { kind: "linear", offsetMm: 8, textOverride: "Verify in field" } },
    { type: "create_sheet", sheetId: "s", number: "A-501", name: "Wall details" },
    { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 250 }, scale: 10 },
  ]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command as unknown as Command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    m = result.model;
  }
  return m;
}

it("writes every text of a sheet in capitals", () => {
  const doc = DxfReader.readFromStream(exportDxf(model(), { kind: "sheet", sheetId: "s" as never }).bytes);
  const words: string[] = [];
  const read = (entities: Iterable<Entity>) => {
    for (const e of entities) {
      if (e instanceof TextEntity || e instanceof MText) words.push(e.value);
      if (e instanceof Dimension && e.text) words.push(e.text);
    }
  };
  for (const block of doc.blockRecords ?? []) read(block.entities);
  // Formatting codes such as \fArial|b1; aren't words.
  const plain = words.map((w) => w.replace(/\\[fpHCc][^;]*;|\\[LlP]/g, ""));
  // Only the units, one of them half bold, keep a small letter.
  expect(plain.join("\n")).toContain("PRESSURE 760 mmHg OR 29.92 inHg");
  expect(plain.join("\n")).toContain("m/sVELOCITY (m/s)5 m/sM-101");
  expect(plain.join("\n").replace("760 mmHg OR 29.92 inHg", "").replaceAll("m/s", "").match(/\p{Ll}/gu)).toEqual(["m", "m"]);
  expect(plain.join("\n")).toContain("TRIP 30 mA, NOT 30 MA");
  expect(plain.join("\n").replace(/[{}]/g, "")).toContain("SET AT 5 mW");
  for (const w of ["SEAL ALL JOINTS", "VERIFY IN FIELD", "WALL DETAILS"]) expect(plain.join("\n")).toContain(w);
});
