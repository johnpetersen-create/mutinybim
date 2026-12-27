// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A room's lighting target, and whether its egress lighting is checked, follow
 * the use picked for it whatever the room is called. Built-in use ids join
 * their words with "_", which a word boundary doesn't see.
 */
import { BUILTIN_SPACE_USES } from "@permitzip/bim-library";
import { asElementId, DEFAULT_SETTINGS, type BimElement, type ModelState, type Space } from "@permitzip/bim-kernel";
import { evaluateEgressPhotometrics } from "../src";
import { isEgressSpace, resolveNormalLightingTarget, roomWords } from "../src/photometrics/standards";

const core = { version: 1, authoredRev: {} };
const M = 1000;
function model(useId: string, name = "Room", builtinUseId?: string): ModelState {
  const space: Space = { ...core, id: asElementId("R1"), kind: "space", number: "101", name, levelId: asElementId("L1"), bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: 6 * M, y: 0 }, { x: 6 * M, y: 5 * M }, { x: 0, y: 5 * M }] }, origin: { kind: "drawn" }, use: { libraryId: builtinUseId ? "firm" : "builtin:space-uses", useId, name: useId, rates: [], ...(builtinUseId ? { builtinUseId } : {}) } } as unknown as Space;
  const level = { ...core, id: asElementId("L1"), kind: "level", name: "L1", elevationMm: 0, buildingStory: true } as unknown as BimElement;
  return { modelId: "room-words", revision: 1, elements: { L1: level, R1: space }, connections: [], settings: DEFAULT_SETTINGS } as unknown as ModelState;
}
const target = (use: string, name = "Room 101") => resolveNormalLightingTarget(use, name).occupancyKey;

describe("a room's use, read as words", () => {
  it("puts an entry lobby and a reception area on the egress lighting check under any name", () => {
    for (const use of ["main_entry_lobby", "reception_area", "corridor", "example.exit_corridor"]) {
      expect(isEgressSpace(use, "Room 101")).toBe(true);
      expect(evaluateEgressPhotometrics(model(use)).paths.map((p) => p.pathId)).toEqual(["R1"]);
    }
  });

  it("puts no other built-in use there: a lecture hall and a data entry room aren't ways out", () => {
    expect(BUILTIN_SPACE_USES.map((u) => u.id).filter((id) => isEgressSpace(id, "Room 101")).sort()).toEqual(["corridor", "main_entry_lobby", "reception_area"]);
    expect(evaluateEgressPhotometrics(model("lecture_hall")).paths).toEqual([]);
    expect([target("lecture_hall"), target("telephone_data_entry")]).toEqual(["classroom", "default"]);
  });

  it("follows the explicit built-in link before reading words from a firm use id", () => {
    const lobby = model("firm.101", "Room 101", "main_entry_lobby");
    const office = model("reception_area", "Room 101", "office_space");
    expect(evaluateEgressPhotometrics(lobby).paths.map((p) => p.pathId)).toEqual(["R1"]);
    expect(evaluateEgressPhotometrics(office).paths).toEqual([]);
  });

  it("gives each built-in use its own lighting target", () => {
    const targets = { main_entry_lobby: "lobby", reception_area: "lobby", office_space: "office_enclosed", conference_meeting: "conference", toilet_public: "restroom", classroom_5_8: "classroom", copy_printing_room: "print_copy", retail_sales: "retail", kitchen_cooking: "kitchen", storage: "storage" };
    expect(Object.fromEntries(Object.keys(targets).map((id) => [id, target(id)]))).toEqual(targets);
  });

  it("reads a room's name as written, and a use named as a target still wins", () => {
    expect(roomWords(undefined, "Lecture Hall 2")).toBe("Lecture Hall 2");
    expect(isEgressSpace(undefined, "Lecture Hall 2")).toBe(true);
    expect(isEgressSpace("office_space", "North Lobby")).toBe(true);
    expect(target("office_open")).toBe("office_open");
  });
});
