/**
 * @jest-environment node
 *
 * A building asks every part where it stands before it asks what its body was
 * made from. The second needs the part's whole solid, so it waits until asked.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serviceBodyOf } from "../src";

const cabinet = {
  familyName: "Unit", typeName: "Sample", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }], source: { kind: "builtin", libraryVersion: "test" },
};

it("works out what a part's body is read as only when that is asked", () => {
  const commands = [
    { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
    { type: "place_part", partId: "unit", typeId: "cabinet", levelId: "l1", position: { x: 900, y: 0 }, mark: "U-1", partType: cabinet },
  ] as unknown as Command[];
  const empty = { modelId: "m", revision: 0, elements: {}, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
  const { elements } = withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const made = executeCommand(model, command);
    if (!made.ok) throw new Error(made.error.message);
    return made.model;
  }, empty));
  const unit = elements["unit"];
  if (unit?.kind !== "part") throw new Error("no part");
  // Placing its solids reads where the part stands, so count that.
  let reads = 0;
  const { position } = unit;
  const watched = Object.defineProperty({ ...unit }, "position", { enumerable: true, get: () => (reads++, position) });
  const body = serviceBodyOf(elements, watched);
  expect(body?.box.min.x).toBeCloseTo(600);
  const forBox = reads;
  expect(forBox).toBeGreaterThan(0);
  expect(body?.approximation).toBeUndefined();
  expect(reads).toBeGreaterThan(forBox);
  // Once made, they are kept.
  const made = reads;
  expect(body?.pieces()).toHaveLength(1);
  expect(reads).toBe(made);
});
