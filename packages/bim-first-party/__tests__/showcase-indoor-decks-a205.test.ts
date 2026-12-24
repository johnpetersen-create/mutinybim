/**
 * @jest-environment node
 *
 * Showcase A-205: with its rooms placed, the envelope check reports the attic floor, the roof deck
 * under a canopy and the outside window, and leaves the deck and the doors
 * inside the tall hall alone. The Showcase saves no rooms there, and no
 * building schedule lists the strip.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { INDOOR_DECKS_FINDINGS, INDOOR_DECKS_GROUP, INDOOR_DECKS_IDS, INDOOR_DECKS_ROOMS, INDOOR_DECKS_SHEET } from "../src/seed/showcase-indoor-decks";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-a205");
const strip = new Set<string>(Object.values(INDOOR_DECKS_IDS).flat());

describe("Showcase A-205: decks indoors, under an attic and outdoors", () => {
  const log = new Log(model);
  for (const { id, ...room } of INDOOR_DECKS_ROOMS) log.ok({ type: "place_space_in_walls", spaceId: id, levelId: "L1", ...room });
  const withRooms = log.head;
  const found = withModelStatePacks(withRooms, () => {
    const engine = new LintEngine();
    engine.build(withRooms, []);
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } });
  });

  it("reports the attic floor, the roof deck and the outside window, and nothing else on the strip", () => {
    const onStrip = found.filter((f) => f.rule === "envelope-missing-thermal-data" && f.elementIds.some((id) => strip.has(id)));
    expect(onStrip.map((f) => [f.rule, ...f.elementIds]).sort()).toEqual(INDOOR_DECKS_FINDINGS.map(([id]) => ["envelope-missing-thermal-data", id]).sort());
    for (const [id, says] of INDOOR_DECKS_FINDINGS) expect(onStrip.find((f) => (f.elementIds as readonly string[]).includes(id))?.message).toContain(says);
  });

  it("stays out of the building's schedules, and saves no rooms for its loads to count", () => {
    expect(INDOOR_DECKS_ROOMS.filter(({ id }) => id in model.elements)).toEqual([]);
    expect(isShowcaseStudyGroup(INDOOR_DECKS_GROUP)).toBe(true);
  });

  it("prints the three bays with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, INDOOR_DECKS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("WHICH SLABS AND DOORS FACE THE OUTDOORS");
    expect(sheetProof(model, INDOOR_DECKS_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });

  it("tags the three slabs in section with their own marks", () => {
    const changed = new Log(model);
    const slabs = [INDOOR_DECKS_IDS.deck[0], INDOOR_DECKS_IDS.atticFloor[0], INDOOR_DECKS_IDS.roofDeck[0]];
    const printed = (m: typeof model) => {
      const svg = sceneToSvg(buildSheetSceneFor(m, INDOOR_DECKS_SHEET, { projectName: "Showcase" }));
      return [...svg.matchAll(/>([A-Z]+-\d+)</g)].map((found) => found[1]);
    };
    expect(printed(model)).toEqual(expect.arrayContaining(["D-1", "AF-1", "RD-1"]));
    slabs.forEach((id, i) => changed.ok({ type: "set_element_values", elementIds: [id], values: { mark: `ZZ-${i + 1}` } }));
    const after = printed(changed.head);
    expect(after).toEqual(expect.arrayContaining(["ZZ-1", "ZZ-2", "ZZ-3"]));
    for (const mark of ["D-1", "AF-1", "RD-1"]) expect(after).not.toContain(mark);
  });
});
