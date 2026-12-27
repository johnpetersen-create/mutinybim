/**
 * @jest-environment node
 *
 * A wall, a table and a cabinet on a plan print to the vector PDF: the file once held only the wall.
 */
import { buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- test-only PDF verification of the printed plan
import { renderSheetPdf } from "@permitzip/bim-sheets";

const META = { title: "A-1", modelRevision: 1, snapshotSha256: "0".repeat(64), renderer: "test" } as const;

function model(componentFootprints?: { furniture: boolean; casework: boolean }): ModelState {
  let m: ModelState = { modelId: "footprints-pdf", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const piece = (elementId: string, category: string, x: number) => ({ type: "create_element", elementId, levelId: "L1", kind: "component", category, placement: { kind: "point", position: { x, y: 1500 }, rotationDeg: 0 }, size: { widthMm: 1200, depthMm: 600 } });
  const commands = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 150, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } },
    piece("table", "furniture", 1200),
    piece("cabinet", "casework", 3600),
    { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -500, y: -500 }, max: { x: 5500, y: 2500 } }, props: { level: "Level 1", scale: 20, ...(componentFootprints ? { componentFootprints } : {}) } },
    { type: "create_sheet", sheetId: "sh", number: "A-1", name: "Plan" },
    { type: "place_viewport", viewportId: "vp", sheetId: "sh", viewId: "plan", center: { x: 300, y: 250 } },
  ];
  return withUpgradePolicy(() => true, () => {
    for (const command of commands) {
      const r = executeCommand(m, commandSchema.parse(command));
      if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
      m = { ...r.model, revision: (m.revision + 1) as Revision };
    }
    return m;
  });
}

beforeAll(() => installFirstPartyAddOns());

it("prints furniture and casework beside the wall, in the SVG and the vector PDF", async () => {
  const scene = (m: ModelState) => buildSheetSceneFor(m, "sh", { projectName: "T" });
  const drawn = scene(model());
  const wallOnly = scene(model({ furniture: false, casework: false }));
  expect(drawn.primitives.length - wallOnly.primitives.length).toBe(8);
  expect(sceneToSvg(drawn)).not.toBe(sceneToSvg(wallOnly));
  const [withPieces, without] = [await renderSheetPdf(drawn, META), await renderSheetPdf(wallOnly, META)];
  expect(withPieces.bytes.length).toBeGreaterThan(without.bytes.length);
});
