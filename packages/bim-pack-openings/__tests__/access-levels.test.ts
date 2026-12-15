/** @jest-environment node */
// Idea #371 (first step): an access level names the doors it lets a person through, and a card-reader door that no
// level names is flagged. The levels are the script's own input; nothing is saved. All values are made up.
import { withPackSet } from "@permitzip/bim-pack";
import { PACK_READ_POINT, activePackSet, isPackRefusal } from "@permitzip/bim-kernel/packs";
import type { ModelState } from "@permitzip/bim-kernel";
import { openings, openingsShowcaseCommands } from "../src";
import { apply, door, emptyModel, level, openingsSet, wall } from "./helpers/model";

const set = openingsSet();
const READER = { "openings.security_type": "SEC-EM-READER" };

/** Three reader doors (D-1 to D-3), a door with no reader (D-4), one whose reader is project-specific (D-5), and one naming no security type (D-6). */
const model: ModelState = apply(set, emptyModel("access-levels"), [
  level,
  wall("W-1", 0),
  wall("W-2", 1),
  wall("W-3", 2),
  wall("W-4", 3),
  wall("W-5", 4),
  wall("W-6", 5),
  door("D-1", "W-1", READER),
  door("D-2", "W-2", READER),
  door("D-3", "W-3", READER),
  door("D-4", "W-4", { "openings.security_type": "SEC-NONE" }),
  door("D-5", "W-5", { "openings.security_type": "SEC-INTERLOCK" }),
  door("D-6", "W-6", {}),
]);
const STAFF = { name: "Staff, weekdays", doors: ["D-1", "D-2"] };

function read(input: unknown, m: ModelState = model, scope?: { holdsAll(kind: string): boolean }): unknown {
  return withPackSet(set, () => {
    const def = activePackSet().items(PACK_READ_POINT).find((r) => r.id === "openings.access_gaps") as { run(m: ModelState, i: unknown, s?: unknown): unknown } | undefined;
    if (!def) throw new Error("no read openings.access_gaps");
    return def.run(m, input, scope);
  });
}
const refusal = (out: unknown): string => {
  expect(isPackRefusal(out)).toBe(true);
  return (out as { refused: string }).refused;
};

describe("access levels against card-reader doors", () => {
  it("one level names two reader doors; the third reader door is flagged", () => {
    const r = openings.accessGaps(model, [STAFF]);
    expect(r.readerDoors.map((d) => d.elementId)).toEqual(["D-1", "D-2", "D-3"]);
    expect(r.unnamed).toEqual([{ elementId: "D-3", mark: "D-3", securityType: "SEC-EM-READER", levels: [] }]);
    expect(r.readerDoors.find((d) => d.elementId === "D-1")?.levels).toEqual(["Staff, weekdays"]);
  });

  it("control: once a second level names the third door, nothing is flagged", () => {
    const r = openings.accessGaps(model, [STAFF, { name: "Plant room", doors: ["D-3"] }]);
    expect(r.unnamed).toEqual([]);
    expect(r.notes).toEqual([]);
  });

  it("lists every level in input order and counts a repeated door only once per level", () => {
    const levels = [STAFF, { name: "Evenings", doors: ["D-1", "D-1"] }, { name: "Visitors", doors: ["D-1"] }];
    const r = openings.accessGaps(model, levels);
    expect(r.readerDoors.find((d) => d.elementId === "D-1")?.levels).toEqual(["Staff, weekdays", "Evenings", "Visitors"]);
    expect(r.readerDoors.find((d) => d.elementId === "D-2")?.levels).toEqual(["Staff, weekdays"]);
  });

  it("a door whose security type doesn't say whether it has a reader is listed as unclear, not guessed", () => {
    const r = openings.accessGaps(model, [STAFF]);
    expect(r.unclear).toEqual([{ elementId: "D-5", mark: "D-5", securityType: "SEC-INTERLOCK", levels: [], reader: "Project-specific" }]);
    expect(r.readerDoors.map((d) => d.elementId)).not.toContain("D-5");
    expect(r.readerDoors.map((d) => d.elementId)).not.toContain("D-6");
  });

  it("a level naming something that isn't a reader door says so in words", () => {
    const r = openings.accessGaps(model, [{ name: "Visitors", doors: ["D-4", "D-6", "W-1", "D-99"] }, { name: "Empty", doors: [] }]);
    expect(r.notes).toEqual([
      'Access level "Visitors" names D-4, whose security type has no card reader.',
      'Access level "Visitors" names D-6, which names no security type, so whether it has a reader isn\'t known.',
      'Access level "Visitors" names W-1, which isn\'t a door.',
      'Access level "Visitors" names D-99, which isn\'t in the model this read was given.',
      'Access level "Empty" names no door.',
    ]);
  });

  it("a code the library doesn't hold is unclear, with the reason", () => {
    const m = apply(set, model, [{ type: "set_element_values", elementIds: ["D-3"], values: { "openings.security_type": "SEC-MADE-UP" } }]);
    expect(openings.accessGaps(m, [STAFF]).unclear.find((d) => d.elementId === "D-3")?.reader).toBe("SEC-MADE-UP isn't a security type in the opening library");
  });
});

describe("the openings.access_gaps read", () => {
  it("returns what openings.accessGaps returns", () => {
    expect(read({ levels: [STAFF] })).toStrictEqual(openings.accessGaps(model, [STAFF]));
  });

  it("refuses a bad input, naming the field", () => {
    expect(refusal(read({ level: [STAFF] }))).toMatch(/level/);
    expect(refusal(read({ levels: [{ name: " ", doors: ["D-1"] }] }))).toMatch(/name/);
    expect(refusal(read({ levels: [{ name: "Staff", doors: [7] }] }))).toMatch(/doors/);
  });

  it("refuses when the script's reads don't hold every door, since a missed reader door is what it looks for", () => {
    expect(refusal(read({ levels: [STAFF] }, model, { holdsAll: (k) => k !== "opening" }))).toMatch(/"opening" to reads\.kinds/);
    const noDoors: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([, el]) => el.kind !== "opening")) };
    expect(refusal(read({ levels: [STAFF] }, noDoors))).toMatch(/can't see any door/);
    expect(isPackRefusal(read({ levels: [STAFF] }, model, { holdsAll: () => true }))).toBe(false);
  });

  it("on the Showcase, the electrified office door OP-2 is the reader door no level names", () => {
    const base = apply(set, emptyModel("access-showcase"), [level]);
    const showcase = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
    const r = read({ levels: [] }, showcase) as ReturnType<typeof openings.accessGaps>;
    expect(r.unnamed.map((d) => d.mark)).toEqual(["OP-2"]);
  });
});
