// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type RoomProgramComparison, type SpaceAdjacencyReport } from "@permitzip/bim-script";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { ROOM_PROGRAM_SHOWCASE_BRIEF as BRIEF, ROOM_PROGRAM_SHOWCASE_PAIRS as PAIRS, ROOM_PROGRAM_SHOWCASE_SHEET as SHEET } from "../src/seed/showcase-room-program";

/** Run both reads the way a script on the Showcase does, with the reads it declares. */
async function read(model: ModelState): Promise<{ adjacency: SpaceAdjacencyReport; program: RoomProgramComparison }> {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["space", "wall", "opening", "space_separator", "ceiling", "slab", "roof"] },
    parameters: {},
    run(ctx) {
      ctx.report("adjacency", building.spaceAdjacency(ctx, PAIRS));
      ctx.report("program", building.roomProgramComparison(ctx, {
        name: BRIEF.name,
        targets: BRIEF.targets.map((t) => ({ use: { libraryId: "builtin:space-uses", useId: t.useId }, requiredCount: t.requiredCount, targetAreaPerSpace: units.of("area", t.m2, "m2") })),
        actualSpaceIds: BRIEF.spaceIds,
      }));
    },
  });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, []), values: {}, scriptHash: "a1165" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  expect(output.batches).toEqual([]);
  const value = (label: string) => output.report?.find((r) => r.label === label)?.value;
  return { adjacency: value("adjacency") as SpaceAdjacencyReport, program: value("program") as RoomProgramComparison };
}

describe("Showcase A-1165 room program check", () => {
  const model = createShowcaseDemoModel();
  const note = sceneToSvg(buildSheetSceneFor(model, SHEET, { projectName: "Showcase" })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("states what the adjacency read finds: one required link met, one blocked by a wall, a prohibited door", async () => {
    const { adjacency } = await read(model);
    expect(adjacency).toMatchObject({
      status: "checked", requiredNotMet: 1, preferredNotMet: 0, prohibitedViolated: 1,
      pairs: [
        { a: "sp-103", b: "sp-104", outcome: "met", access: [{ elementId: "d-104", openingType: "door" }] },
        // The duct and pipe holes in the wet wall are no way through.
        { a: "sp-101", b: "sp-102", boundary: "wall", wallIds: ["w-l1-wet"], outcome: "not_met", access: [], otherOpenings: expect.arrayContaining(["wc-core-1-1"]) },
        { a: "sp-104", b: "sp-105", outcome: "met", access: [{ elementId: "d-106" }] },
        // d-103, the restroom door further along the same wall, is no link between 101 and 103.
        { a: "sp-101", b: "sp-103", outcome: "violated", access: [{ elementId: "d-102" }] },
      ],
    });
    for (const words of ["THROUGH DOOR D-104", "THEY SHARE WALL W-L1-WET, BUT NO DOOR OR OPENING CROSSES IT", "THROUGH DOOR D-106", "VIOLATED, THROUGH DOOR D-102"]) expect(note).toContain(words);
  });

  it("does not route 101 through restroom door d-103 when its own door is removed", async () => {
    const elements = { ...model.elements };
    // Keep only the neighbour's door. A duct or pipe opening on the first face would
    // also make that face's opening list nonempty and hide the false connection.
    for (const el of Object.values(elements)) {
      if (el.kind === "opening" && el.hostId === "w-l1-core" && el.id !== "d-103") delete elements[el.id];
    }
    expect(elements["d-103"]?.kind).toBe("opening");
    const { adjacency } = await read({ ...model, elements });
    if (adjacency.status !== "checked") throw new Error(adjacency.reason);
    expect(adjacency.prohibitedViolated).toBe(0);
    expect(adjacency.pairs[3]).toMatchObject({
      a: "sp-101", b: "sp-103", boundary: "wall", wallIds: ["w-l1-core"],
      outcome: "met", connected: false, access: [],
    });
  });

  it("states what the program read finds: offices and storage as asked, one public toilet short", async () => {
    const { program } = await read(model);
    expect(program).toMatchObject({
      status: "compared", suppliedCount: 5, unclassifiedCount: 0, outsideProgramCount: 0,
      rows: [
        { use: { useId: "office_space" }, requiredCount: 3, actualCount: 3, countDifference: 0 },
        { use: { useId: "toilet_public" }, requiredCount: 2, actualCount: 1, countDifference: -1 },
        { use: { useId: "storage" }, requiredCount: 1, actualCount: 1, countDifference: 0 },
      ],
    });
    const m2 = (id: string) => {
      const s = program.spaces.find((x) => x.spaceId === id);
      return s?.status === "measured" ? s.planArea.value.toFixed(1) : null;
    };
    expect([m2("sp-105"), m2("sp-102"), m2("sp-101")]).toEqual(["6.3", "11.7", "35.1"]);
    for (const words of ["3 OFFICES OF 40 m² ASKED, 3 FOUND", "105 AT 6.3 m²", "1 FOUND (102, 11.7 m²): ONE SHORT", "1 FOUND (101, 35.1 m²)"]) expect(note).toContain(words);
  });

  it.each(["imperial", "metric"] as const)("prints in %s with nothing overlapping", (system) => {
    const switched = showcaseInUnits(model, system);
    const scene = buildSheetSceneFor(switched, SHEET, { projectName: "MutinyBIM Showcase" });
    expect(scene.titleBlockFits?.some((fit) => fit.field === "sheet_title")).not.toBe(true);
    expect(sheetProof(switched, SHEET).findings).toEqual([]);
  });

  it("checks 1-hop adjacency and pasted CSV brief on the Showcase Level 1 rooms", async () => {
    const csv = [
      "use,count,target_area",
      "office_space,3,40 m2",
      "toilet_public,2,12 m2",
      "storage,1,30 m2",
    ].join("\n");
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["space", "wall", "opening", "space_separator", "ceiling", "slab", "roof"] },
      parameters: {},
      run(ctx) {
        ctx.report("via", building.spaceAdjacency(ctx, [{ a: "sp-103", b: "sp-105", relation: "required_via_one" }]));
        ctx.report("csv", building.roomProgramComparison(ctx, { name: BRIEF.name, table: csv, actualSpaceIds: BRIEF.spaceIds }));
      },
    });
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, []), values: {}, scriptHash: "a1165-ext" });
    if (output.kind !== "edits") throw new Error(JSON.stringify(output));
    expect(output.batches).toEqual([]);
    const via = output.report?.find((r) => r.label === "via")?.value as SpaceAdjacencyReport;
    const prog = output.report?.find((r) => r.label === "csv")?.value as RoomProgramComparison;
    expect(via).toMatchObject({
      status: "checked",
      requiredNotMet: 0,
      pairs: [{
        a: "sp-103", b: "sp-105", relation: "required_via_one", connected: true, outcome: "met",
        via: [{
          spaceId: "sp-104",
          firstHop: { from: "sp-103", to: "sp-104", access: [{ elementId: "d-104" }] },
          secondHop: { from: "sp-104", to: "sp-105", access: [{ elementId: "d-106" }] },
        }],
      }],
    });
    expect(prog).toMatchObject({
      status: "compared",
      briefSource: { kind: "table", format: "csv" },
      rows: [
        { use: { useId: "office_space" }, requiredCount: 3, actualCount: 3, countDifference: 0 },
        { use: { useId: "toilet_public" }, requiredCount: 2, actualCount: 1, countDifference: -1 },
        { use: { useId: "storage" }, requiredCount: 1, actualCount: 1, countDifference: 0 },
      ],
    });
  });
});
