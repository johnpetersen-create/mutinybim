/**
 * @jest-environment node
 *
 * Showcase A-208: two walls made alike with a door and two recesses, one after its end was moved. The recess beside the
 * door stays there, the one that runs to the end follows it, a cabinet in
 * one is clear of the wall, and the sheet prints clean.
 */
import { buildSheetSceneFor, measureElement, recessProblems, sceneToSvg, sheetProof, wallCutsOf } from "@permitzip/bim-kernel";
import { clearanceEvidence, LintEngine, DEFAULT_LINT_CONFIG } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";
import { WALL_RECESS_GROUP, WALL_RECESS_IDS, WALL_RECESS_SHEET, WALL_RECESS_VOLUMES_CF } from "../src/seed/showcase-wall-recesses";

const FT = 304.8;
const model = createShowcaseDemoModel("showcase-a208");
const { made, dragged, doors, cabinet } = WALL_RECESS_IDS;
const wallOf = (id: string) => {
  const el = model.elements[id];
  if (el?.kind !== "wall") throw new Error(`${id} is not a wall`);
  return el;
};
/** Where a wall's door and recesses are from the west end of WR-1, ft. */
const inPlan = (id: string, doorId: string) => {
  const wall = wallOf(id), door = model.elements[doorId];
  if (door?.kind !== "opening") throw new Error(`${doorId} is not an opening`);
  const from = (mm: number): number => Math.round((wall.start.x - wallOf(made).start.x + mm) / FT * 100) / 100;
  const { recesses, unfit } = wallCutsOf(model.elements, wall);
  return { door: from(door.offset), recesses: Object.fromEntries(recesses.map((r) => [r.id, [from(r.a), from(r.b)]])), unfit };
};

describe("Showcase A-208: recesses in a wall", () => {
  it("keeps one beside the door when the wall's end moves, and lets the other follow the end", () => {
    expect(inPlan(made, doors[0])).toEqual({ door: 8, recesses: { cabinet: [11, 13], shelves: [0, 4] }, unfit: [] });
    expect(inPlan(dragged, doors[1])).toEqual({ door: 8, recesses: { cabinet: [11, 13], shelves: [-4, 4] }, unfit: [] });
    for (const id of [made, dragged]) expect(recessProblems(model.elements, wallOf(id))).toEqual([]);
  });

  it("takes the recesses out of each wall's volume", () => {
    const volume = (id: string): number => (measureElement(model.elements, wallOf(id))?.values["qto.volume"] ?? NaN) / 0.3048 ** 3;
    expect(volume(made)).toBeCloseTo(WALL_RECESS_VOLUMES_CF.made, 1);
    expect(volume(dragged)).toBeCloseTo(WALL_RECESS_VOLUMES_CF.dragged, 1);
  });

  it("has a cabinet that is clear of the wall it stands in, half an inch off its back", () => {
    const wall = wallOf(dragged);
    const clashes = (elements: typeof model.elements) => {
      const engine = new LintEngine();
      engine.build({ ...model, elements });
      return engine.check({ config: DEFAULT_LINT_CONFIG, ids: [cabinet] }).filter((f) => f.elementIds.includes(cabinet)).map((f) => f.rule);
    };
    expect(clashes(model.elements)).toEqual([]);
    const { cuts: _cuts, ...whole } = wall;
    expect(clashes({ ...model.elements, [dragged]: whole })).toEqual(["clash-hard"]);
    // The same cabinet 2 ft further along, where the wall has no recess.
    const placed = model.elements[cabinet];
    if (placed?.kind !== "part" || placed.host?.kind !== "wall_face") throw new Error("the cabinet isn't on the wall");
    const beside = { ...placed, position: { ...placed.position, x: placed.position.x + 2 * FT }, host: { ...placed.host, stationMm: placed.host.stationMm + 2 * FT } };
    expect(clashes({ ...model.elements, [cabinet]: beside })).toEqual(["clash-hard"]);
    const evidence = clearanceEvidence(model.elements, cabinet, dragged);
    expect(evidence.status).toBe("measured");
    expect(evidence.gapMm).toBeCloseTo(12.7, 1);
  });

  it("keeps a door hosted where a recess from end to end takes it in whole (#287)", () => {
    const { through, throughDoor } = WALL_RECESS_IDS;
    const door = model.elements[throughDoor];
    expect(door).toMatchObject({ kind: "opening", openingType: "door", hostId: through, width: 3 * FT, height: 7 * FT });
    expect(wallCutsOf(model.elements, wallOf(through)).recesses).toMatchObject([{ id: "end-to-end", a: 0, b: 20 * FT }]);
    expect(recessProblems(model.elements, wallOf(through))).toEqual([]);
    expect((measureElement(model.elements, wallOf(through))?.values["qto.volume"] ?? NaN) / 0.3048 ** 3).toBeCloseTo(WALL_RECESS_VOLUMES_CF.through, 1);
  });

  it("stays out of the building's door and quantity schedules and prints with no overlaps", () => {
    expect(isShowcaseStudyGroup(WALL_RECESS_GROUP)).toBe(true);
    const svg = sceneToSvg(buildSheetSceneFor(model, WALL_RECESS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    for (const text of ["RECESSES IN A WALL", "WR-1", "WR-2", "WR-3", "FEC-1"]) expect(svg).toContain(text);
    expect(sheetProof(model, WALL_RECESS_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
