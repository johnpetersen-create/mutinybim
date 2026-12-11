/**
 * @jest-environment node
 *
 * Print Proof's own reads, with drawing stubbed out so only the proof's reads
 * are counted. The label check runs on every model revision while the
 * Coordination pane is open, once per sheet, so what it reads per viewport
 * adds up at 250k and 1M elements: the grid labels come from the kind index,
 * once for the sheet, however many views the sheet places.
 *
 * Fails on the old code: every placed view read the grids again.
 *
 * @mutinybim-bare-kernel: the shared setup would otherwise load the kernel
 * before the store and drawing stand-ins below are in place, and nothing
 * would be counted.
 */
import * as store from "../src/store";
import { DEFAULT_SETTINGS, commandSchema, executeCommand, sheetProof, type ModelState } from "../src";

jest.mock("../src/store", () => {
  const actual: typeof import("../src/store") = jest.requireActual("../src/store");
  return { ...actual, elementsOfKind: jest.fn(actual.elementsOfKind), elementValues: jest.fn(actual.elementValues) };
});
jest.mock("../src/drawing/views", () => {
  const actual: typeof import("../src/drawing/views") = jest.requireActual("../src/drawing/views");
  return { ...actual, drawView: jest.fn(), planAutoPartMarks: jest.fn(() => []), buildSheetSceneFor: jest.fn(() => ({ primitives: [], textBlocks: [] })) };
});
const kindReads = store.elementsOfKind as jest.MockedFunction<typeof store.elementsOfKind>;
const fullReads = store.elementValues as jest.MockedFunction<typeof store.elementValues>;

const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

/** One level and `views` plans of it, all placed on sheet A-101. */
function sheetWithPlans(views: number): ModelState {
  let m: ModelState = { modelId: "proof-reads", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "create_sheet", sheetId: "s-1", number: "A-101", name: "Plans" });
  for (let i = 0; i < views; i++) {
    m = run(m, { type: "create_view", viewId: `v-${i}`, name: `Plan ${i}`, viewType: "floor_plan", props: { level: "Level 1", scale: 96 }, crop: { min: { x: 0, y: 0 }, max: { x: 20 * FT, y: 20 * FT } } });
    m = run(m, { type: "place_viewport", viewportId: `vp-${i}`, sheetId: "s-1", viewId: `v-${i}`, center: { x: 100 + i * 90, y: 200 } });
  }
  return m;
}

const gridReads = () => kindReads.mock.calls.filter(([, ...kinds]) => kinds.includes("grid")).length;

describe("sheetProof reads", () => {
  it("reads the grid labels once for a sheet, not once per placed view, and never walks the whole model", () => {
    for (const views of [1, 6]) {
      const m = sheetWithPlans(views);
      // The first proof may build the shared indexes; the second is what every later revision of the pane pays.
      sheetProof(m, "s-1", { labelsOnly: true });
      kindReads.mockClear();
      fullReads.mockClear();
      const proof = sheetProof(m, "s-1", { labelsOnly: true });
      expect(proof.views.map((v) => v.viewId)).toEqual(Array.from({ length: views }, (_, i) => `v-${i}`));
      expect({ views, gridReads: gridReads() }).toEqual({ views, gridReads: 1 });
      expect(fullReads).not.toHaveBeenCalled();
    }
  });
});
