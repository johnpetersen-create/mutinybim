/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, canonicalJson, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { checkPartPlacement, checkStraightMove, linkedMoveBounds, type PartPlacementSpec } from "../src";

const boxType: PartTypeDefinition = {
  familyName: "Synthetic move study", typeName: "Box", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [{ name: "extra", label: "Extra", kind: "length", unit: "mm", min: 0, max: 100, default: 0 }],
  symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
  geometry: [{ kind: "box", center: [0, 0, 50], size: [100, 100, 100] }],
};

function fixture(lowHeight: number, offsetMm = 12.7): ModelState {
  let model: ModelState = { modelId: "synthetic-placement", revision: 1 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const add = (command: Command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw Error(result.error.message);
    model = result.model;
  };
  add({ type: "create_level", levelId: "level", name: "Study level", elevationMm: 1000 });
  add({ type: "place_part", partId: "original", typeId: "box", partType: boxType, levelId: "level", position: { x: 0, y: 0 }, rotationDeg: 0, offsetMm, values: { extra: 17 }, mark: "01" });
  add({ type: "place_part", partId: "low", typeId: "obstacle", partType: { ...boxType, typeName: "Low box", instanceParams: [], geometry: [{ kind: "box", center: [0, 0, lowHeight / 2], size: [50, 50, lowHeight] }] }, levelId: "level", position: { x: 500, y: 0 }, rotationDeg: 0 });
  return model;
}
const target: PartPlacementSpec = { partId: "original", positionMm: { x: 500, y: 0 }, offsetMm: 12.7, rotationDeg: 90 };

it("checks the original raised pose and does not rewrite the saved instance or its values", () => {
  const model = fixture(12), before = canonicalJson(model);
  const result = checkPartPlacement(model, target, []);
  expect(result).toMatchObject({ state: "clear", staticOnly: true, candidate: {
    id: "original", typeId: "box", levelId: "level", offsetMm: 12.7, rotationDeg: 90, position: { x: 500, y: 0 }, values: { extra: 17 },
  } });
  if ("candidate" in result) (result.candidate.values as Record<string, unknown>).extra = 99;
  expect(canonicalJson(model)).toBe(before);
  // Same final XY/yaw, but recreating at zero height would hit the low object.
  const low = fixture(12, 0);
  expect(checkPartPlacement(low, { ...target, offsetMm: 0 }, [])).toMatchObject({ state: "blocked", check: { contacts: [{ obstacleId: "low" }] } });
  expect(checkPartPlacement(model, { ...target, offsetMm: 0 }, [])).toEqual({ state: "not-proven", reason: "height-change-not-checked" });
});

it("reports a raised obstruction, preserves complete linked inventory uncertainty and refuses malformed input", () => {
  const model = fixture(13);
  expect(checkPartPlacement(model, target, [])).toMatchObject({ state: "blocked", check: { contacts: [{ obstacleId: "low" }] } });
  expect(checkPartPlacement(model, { ...target, restsOn: ["low"] }, [])).toMatchObject({ state: "blocked", check: { contacts: [{ obstacleId: "low" }] } });
  const clear = fixture(12);
  expect(checkPartPlacement(clear, target, linkedMoveBounds([]))).toMatchObject({ state: "not-proven", staticOnly: true, check: { unresolved: ["$linked-inventory"] } });
  for (const bad of [{ ...target, positionMm: { x: NaN, y: 0 } }, { ...target, restsOn: ["missing"] }, { ...target, unknown: true }]) {
    expect(checkPartPlacement(clear, bad, [])).toEqual({ state: "not-proven", reason: "invalid-placement" });
  }
});

it("a clear destination is not a proof of the route there", () => {
  const model = fixture(13);
  const farther = { ...target, positionMm: { x: 1000, y: 0 }, rotationDeg: 0 };
  expect(checkPartPlacement(model, farther, [])).toMatchObject({ state: "clear", staticOnly: true });
  expect(checkStraightMove(model, { kind: "slide", partId: "original", localAxis: [1, 0, 0], fromMm: 0, toMm: 1000 }, [])).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "low" }] });
});


it("refuses attached or unavailable parts and a missing support without moving another record", () => {
  const model = fixture(12);
  const original = model.elements.original;
  if (original?.kind !== "part") throw Error("missing original part");
  const attached: ModelState = { ...model, elements: { ...model.elements, original: { ...original, planeId: asElementId("unavailable-plane") } } };
  const before = canonicalJson(attached);
  expect(checkPartPlacement(attached, target, [])).toEqual({ state: "not-proven", reason: "not-a-free-placed-part" });
  expect(canonicalJson(attached)).toBe(before);
  expect(checkPartPlacement(model, { ...target, partId: "missing" }, [])).toEqual({ state: "not-proven", reason: "not-a-free-placed-part" });
  expect(checkPartPlacement(model, { ...target, restsOn: ["missing"] }, [])).toEqual({ state: "not-proven", reason: "invalid-placement" });
});

it("fits a sofa in a wide alcove and not in a narrow one, standing on the floor", () => {
  const block = (typeName: string, x: number, y: number, z: number): PartTypeDefinition => ({ ...boxType, typeName, instanceParams: [], geometry: [{ kind: "box", center: [0, 0, z / 2], size: [x, y, z] }] });
  const alcove = (widthMm: number) => {
    let model = fixture(12, 0);
    const add = (partId: string, partType: PartTypeDefinition, x: number, y: number, offsetMm = 0) => {
      const result = executeCommand(model, { type: "place_part", partId, typeId: `${partId}-type`, partType, levelId: "level", position: { x, y }, rotationDeg: 0, offsetMm });
      if (!result.ok) throw Error(result.error.message);
      model = result.model;
    };
    add("floor", block("Floor", 8000, 8000, 100), 9000, 0, -100);
    add("sofa", block("Sofa", 2000, 900, 800), 7000, 0);
    add("left", block("Side", 100, 1000, 2400), 11000 - widthMm / 2 - 50, 0);
    add("right", block("Side", 100, 1000, 2400), 11000 + widthMm / 2 + 50, 0);
    return checkPartPlacement(model, { partId: "sofa", positionMm: { x: 11000, y: 0 }, offsetMm: 0, rotationDeg: 0, restsOn: ["floor"] }, []);
  };
  expect(alcove(2100)).toMatchObject({ state: "clear" });
  expect(alcove(1950)).toMatchObject({ state: "blocked", check: { contacts: [{ obstacleId: "left" }, { obstacleId: "right" }] } });
  // Touching both sides counts as contact.
  expect(alcove(2000)).toMatchObject({ state: "blocked" });
});

it("refuses a stale part or support marked deleted even when the proposed pose needs no move command", () => {
  const model = fixture(12);
  const part = model.elements.original, support = model.elements.low;
  if (part?.kind !== "part" || support?.kind !== "part") throw new Error("expected two placed parts");
  const saved = { ...target, positionMm: part.position, rotationDeg: part.rotationDeg };
  const removed = { ...part, deleted: true };
  const gone = { ...support, deleted: true };
  expect(checkPartPlacement({ ...model, elements: { ...model.elements, original: removed } }, saved, []))
    .toEqual({ state: "not-proven", reason: "not-a-free-placed-part" });
  expect(checkPartPlacement({ ...model, elements: { ...model.elements, low: gone } }, { ...saved, restsOn: ["low"] }, []))
    .toEqual({ state: "not-proven", reason: "invalid-placement" });
});
