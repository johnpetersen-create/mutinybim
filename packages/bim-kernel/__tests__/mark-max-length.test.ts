/**
 * @jest-environment node
 *
 * One limit for a mark, the same as IFC's Tag: 255 characters (idea #114). Before, the
 * kernel took 40, so a 41-character door or part mark was refused, and a model could
 * not hold what an IFC file holds. A model saved under the old limit is still valid:
 * every mark it has is 40 characters or fewer, well under the new limit.
 */
import { MARK_MAX_LENGTH, builtinPartType } from "../src";
import { element, twoLevels } from "./a13a-fixtures";

const ROOM = [
  { x: 0, y: 0 },
  { x: 6000, y: 0 },
  { x: 6000, y: 4000 },
  { x: 0, y: 4000 },
];

/** A mark exactly `n` characters long that ends in a suffix a crop would lose. */
const markOf = (n: number): string => `${"D".repeat(n - 5)}-EAST`;

it("the shared limit is IFC's 255", () => {
  expect(MARK_MAX_LENGTH).toBe(255);
});

describe.each([40, 41, 255])("a %i-character mark", (n) => {
  it("is kept whole on a door", () => {
    const m = twoLevels();
    m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: ROOM, closed: true });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w-1", s: 1500, side: 1, size: { widthMm: 900 }, mark: markOf(n) });
    expect(element(m.head, "d")).toMatchObject({ mark: markOf(n) });
  });

  it("is kept whole on a part, placed and renamed", () => {
    const lav = builtinPartType("builtin:plumbing-lavatory@1");
    if (!lav) throw new Error("starter library has no lavatory");
    const m = twoLevels();
    m.ok({ type: "place_part", partId: "p", typeId: lav.id, partType: lav.definition, levelId: "L1", position: { x: 0, y: 0 }, mark: markOf(n) });
    expect(element(m.head, "p")).toMatchObject({ mark: markOf(n) });
    m.ok({ type: "set_parameters", id: "p", scope: "instance", mark: `${markOf(n).slice(1)}X` });
    expect(element(m.head, "p")).toMatchObject({ mark: `${markOf(n).slice(1)}X` });
  });
});

describe("a 256-character mark", () => {
  it("is refused on a door and on a part, not cut short", () => {
    const m = twoLevels();
    m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: ROOM, closed: true });
    expect(m.refused({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w-1", s: 1500, side: 1, size: { widthMm: 900 }, mark: markOf(256) })).toMatch(/255/);
    const lav = builtinPartType("builtin:plumbing-lavatory@1");
    if (!lav) throw new Error("starter library has no lavatory");
    expect(m.refused({ type: "place_part", partId: "p", typeId: lav.id, partType: lav.definition, levelId: "L1", position: { x: 0, y: 0 }, mark: markOf(256) })).toMatch(/255/);
  });
});
