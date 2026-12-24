/**
 * @jest-environment node
 *
 * A section's level lines can be dragged only where the drawing prints them.
 *
 * Fails on the previous code: a level hidden in the section kept its invisible grab line, so a drag across blank
 * paper could move a level the section doesn't show.
 */
import { DEFAULT_SETTINGS, buildViewScene, executeCommand, viewOnPaper, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { levelLinesOnPaper } from "../src/editor/view-input/LevelLinesLayer";

const commands: Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
  {
    type: "create_view", viewId: "sec", name: "Section", viewType: "section", crop: { min: { x: 0, y: -500 }, max: { x: 9000, y: 5000 } },
    props: { scale: 50, section: { start: { x: 0, y: 0 }, end: { x: 9000, y: 0 }, depthMm: 3000, direction: 1 } },
  },
];

function run(start: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => cmds.reduce((m, c) => {
    const r = executeCommand(m, c);
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    return { ...r.model, revision: (m.revision + 1) as Revision };
  }, start));
}

function grabbable(m: ModelState): string[] {
  const view = m.elements.sec;
  if (view?.kind !== "view") throw new Error("expected a section");
  return levelLinesOnPaper(m, viewOnPaper(m, view, buildViewScene(m, "sec").frame)).map((l) => l.level.id).sort();
}

it("a level hidden in a section has no line to grab there until it is shown again", () => {
  const all = run({ modelId: "level-lines", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, commands);
  expect(grabbable(all)).toEqual(["L1", "L2"]);
  const hidden = run(all, [{ type: "set_view_properties", viewId: "sec", props: { hiddenElementIds: ["L2"] } }]);
  expect(grabbable(hidden)).toEqual(["L1"]);
  expect(grabbable(run(hidden, [{ type: "set_view_properties", viewId: "sec", props: { hiddenElementIds: [] } }]))).toEqual(["L1", "L2"]);
});
