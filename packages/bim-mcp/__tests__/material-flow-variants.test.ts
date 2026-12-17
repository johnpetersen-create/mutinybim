/** @jest-environment node */
import { resolve } from "node:path";
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState, type Room } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

const repoRoot = resolve(__dirname, "../../..");
const example = KIT_EXAMPLE_SOURCES["material-flow-variants"]!;
const run = (saved: ModelState, source = example) => runScriptThroughCoreTools(saved, source, { repoRoot, apply: true, acceptReports: true });
const rect = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
function commit(model: ModelState, command: Command): ModelState {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
}
function fixture(modelId: string): ModelState {
  const level = commit({ modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  return commit(level, { type: "create_space", spaces: [
    { spaceId: "flow-receive", levelId: "L1", number: "01", name: "Receiving", outline: rect(1000, 4000, 2000, 2000) },
    { spaceId: "flow-stage", levelId: "L1", number: "02", name: "Staging", outline: rect(9000, 4000, 2000, 2000) },
  ] });
}

test("reports the exact shortcut crossing and detour margin without altering the saved concave layout", async () => {
  const model = fixture("synthetic-production");
  const notch = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 7000 }, { x: 8000, y: 7000 },
    { x: 8000, y: 3000 }, { x: 4000, y: 3000 }, { x: 4000, y: 7000 }, { x: 0, y: 7000 }];
  const saved = commit(model, { type: "create_space", spaces: [{ spaceId: "flow-corridor", levelId: "L1", number: "03", name: "Open circulation", outline: notch }] });
  const result = await run(saved);
  expect(result.preview?.status).toBe("reported");
  expect(result.preview?.report).toMatchObject([{ value: { snapshot: { modelId: saved.modelId, revision: saved.revision }, alternatives: [
    { id: "shortcut", state: "contacts_or_exits_boundary", minimumObservedMargin: { value: 0 }, closest: { leg: 1, boundary: "outline" } },
    { id: "around-notch", state: "meets_edge_margin", minimumObservedMargin: { value: 1000 }, closest: { leg: 2, boundary: "outline" } },
  ] } }]);
  expect(result.model).toEqual(saved);
  expect(result.applied).toBeNull();

  const narrow = await run(saved, example.replace("at(2, 2), at(10, 2)", "at(2, 2.8), at(10, 2.8)"));
  expect(narrow.preview?.report).toMatchObject([{ value: { alternatives: [
    { state: "contacts_or_exits_boundary" }, { state: "below_edge_margin", minimumObservedMargin: { value: expect.closeTo(200) } },
  ] } }]);
  expect(narrow.model).toEqual(saved);

  const reverse = await run(saved, example.replace("path: [at(2, 5), at(10, 5)]", "path: [at(10, 5), at(2, 5)]"));
  expect(reverse.preview?.report).toMatchObject([{ value: { alternatives: [{ state: "directed_endpoints_unresolved" }, { state: "meets_edge_margin" }] } }]);
  const stale = await run(saved, example.replace("      zones: [", '      expected: { modelId: "synthetic-production", revision: 1 }, zones: ['));
  expect(stale.preview).toMatchObject({ status: "stopped", message: expect.stringMatching(/revision changed/) });
}, 120_000);

test("a separately saved logistics arrangement respects a native courtyard hole, not merely the outer box", async () => {
  const base = fixture("synthetic-logistics");
  const outline = rect(0, 0, 12000, 7000);
  const hole = rect(4000, 4000, 3000, 2000);
  const id = asElementId("flow-corridor");
  const room: Room = { id, kind: "room", version: 1, authoredRev: {}, partition: { level: "L1", zone: "*", discipline: "architecture" },
    outline, number: "03", name: "Courtyard circulation", areaSqM: 78,
    placement: { kind: "area", levelId: asElementId("L1"), outline, holes: [hole], offsetMm: 0, vertical: "bottom" } };
  const saved = { ...base, revision: asRevision(base.revision + 1), elements: { ...base.elements, [id]: room } };
  const result = await run(saved);
  expect(result.preview?.report).toMatchObject([{ value: { alternatives: [
    { id: "shortcut", state: "contacts_or_exits_boundary", closest: { leg: 1, boundary: "hole", hole: 1 } },
    { id: "around-notch", state: "meets_edge_margin", minimumObservedMargin: { value: 2000 } },
  ] } }]);
  expect(result.model).toEqual(saved);
  const missing = await run(base);
  expect(missing.preview?.report).toMatchObject([{ value: { alternatives: [{ state: "corridor_unread" }, { state: "corridor_unread" }] } }]);
}, 120_000);
