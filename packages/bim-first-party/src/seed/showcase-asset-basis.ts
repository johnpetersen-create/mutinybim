// SPDX-License-Identifier: Apache-2.0
import {
  assetDatumCommands, generateAssetBasis, planAssetEnvelopes, planAssetEnvelopeWalls, planAssetMembers, planAssetRegeneration,
  type AssetDesignBasis, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { assetCoverSpec } from "@permitzip/bim-pack-architecture";

/** Put the two native versions through the same placement planner BIMScript uses. */
export function showcaseAssetBasisPlate(model: ModelState, run: (m: ModelState, commands: readonly Command[]) => ModelState): ModelState {
  const basis = (key: string, label: string, unit: "m" | "ft", span: number, bay: number, floor: number, rise: number): AssetDesignBasis => ({
    assetId: key, name: label, revision: "first-study", unit, datum: { mode: "local" },
    grid: { x: [{ id: "x0", label: "X0", at: 0 }, { id: "x1", label: "X1", at: span }], y: [{ id: "y0", label: "Y0", at: 0 }, { id: "y1", label: "Y1", at: bay }] },
    zones: [{ id: "main", label, x0: "x0", x1: "x1", y0: "y0", y1: "y1", floor: 0, top: floor * 2,
      reference: { state: "specified", basis: `sha256:${"3".repeat(64)}` } }],
    members: [{ id: "axis", label: "Graded line", a: { x: "x0", y: "y1", height: floor }, b: { x: "x1", y: "y1", height: floor + rise },
      reference: { state: "provisional", why: "Awaiting member profile" } }],
    sections: [{ id: "edge-cut", axis: "x", station: "x1" }],
  });
  const source = basis("propagation-hall", "Growing hall", "m", 12, 10, 3, -0.072);
  const reference = { state: "specified", basis: `sha256:${"4".repeat(64)}` } as const;
  // Keep the candidate away from the building and hidden on unrelated views.
  // Mid stations let the floor step around the northwest corner.
  const [x0, x1] = source.grid.x, [y0, y1] = source.grid.y;
  if (!x0 || !x1 || !y0 || !y1) throw new Error("showcase: G-057 needs two stations on each axis");
  const hall: AssetDesignBasis = {
    ...source,
    grid: {
      x: [x0, { id: "xm", label: "XM", at: 6 }, x1].map((g) => ({ ...g, label: "H-" + g.label, at: g.at - 210 })),
      y: [y0, { id: "ym", label: "YM", at: 5 }, y1].map((g) => ({ ...g, label: "H-" + g.label, at: g.at + 340 })),
    },
    envelopes: [
      { id: "floor", label: "Notched hall floor", surface: "floor", top: 0.1, thickness: 0.15, reference,
        outline: [{ x: "x0", y: "y0" }, { x: "x1", y: "y0" }, { x: "x1", y: "y1" }, { x: "xm", y: "y1" }, { x: "xm", y: "ym" }, { x: "x0", y: "ym" }] },
      { id: "cover", label: "Hall shed roof", surface: "shed_cover", underside: 3.4, thickness: 0.2, reference,
        grade: { axis: "x", toward: "positive", rise: 0.05 },
        outline: [{ x: "x0", y: "y0" }, { x: "xm", y: "y0" }, { x: "xm", y: "y1" }, { x: "x0", y: "y1" }] },
      // The east bay is a gable: two declared planes rising 15% from the eaves to a ridge on YM.
      { id: "east-gable", label: "Hall gable roof", surface: "multi_plane_cover", underside: 3.4, thickness: 0.2, reference,
        outline: [{ x: "xm", y: "y0" }, { x: "x1", y: "y0" }, { x: "x1", y: "y1" }, { x: "xm", y: "y1" }],
        planes: [
          { id: "south", outline: [{ x: "xm", y: "y0" }, { x: "x1", y: "y0" }, { x: "x1", y: "ym" }, { x: "xm", y: "ym" }], grade: { axis: "y", toward: "positive", rise: 0.15 } },
          { id: "north", outline: [{ x: "xm", y: "ym" }, { x: "x1", y: "ym" }, { x: "x1", y: "y1" }, { x: "xm", y: "y1" }], grade: { axis: "y", toward: "negative", rise: 0.15 } },
        ] },
    ],
    // Perimeter walls along the west shed cover (south sloped edge + west-south floor edge) and east gable south eave,
    // keeping the north elevation face along Y1 clear so the regenerated graded member stays unobstructed on G-057.
    envelopeWalls: [
      { id: "west-shell", label: "West bay south wall", envelope: "cover", edges: [0], thickness: 0.2,
        base: { envelope: "floor" }, top: { cover: "cover" }, reference },
      { id: "west-eave", label: "West bay eave wall", envelope: "floor", edges: [5], thickness: 0.2,
        top: { cover: "cover" }, reference },
      { id: "east-shell", label: "East bay south wall", envelope: "east-gable", edges: [0], thickness: 0.2,
        base: { envelope: "floor" }, top: { cover: "east-gable" }, reference },
    ],
    members: [
      ...source.members.map((member) => ({ ...member, reference, section: { width: 0.16, depth: 0.22 } })),
      { id: "leg", label: "Held leg", a: { x: "x0", y: "y1", height: 0 }, b: { x: "x0", y: "y1", height: 2.88 },
        reference, section: { width: 0.20, depth: 0.24 } },
    ],
  };
  const before = generateAssetBasis(hall);
  const levelId = "L1", groupId = "group-g057-hall";
  const { bodies } = planAssetMembers(model, before, levelId);
  const covers = planAssetEnvelopes(model, before, levelId, assetCoverSpec).commands;
  const walls = planAssetEnvelopeWalls(model, before, levelId).commands;
  const placed = run(model, [...assetDatumCommands(before, levelId), ...bodies, ...covers, ...walls]);
  const regraded = { ...hall, revision: "regraded",
    members: hall.members.map((m) => m.id === "axis" ? { ...m, b: { ...m.b, height: 3.05 } } : m) };
  const after = generateAssetBasis(regraded);
  const revision = planAssetRegeneration(placed, before, after, levelId, ["propagation-hall-member-leg"]);
  const examples = [before, generateAssetBasis(basis("transfer-depot", "Transfer depot", "ft", 52, 41, 11, 0.13))];
  const viewId = "view-g057-hall", sheetId = "sheet-g057-asset-basis";
  const member = after.members.find((m) => m.id === "propagation-hall-member-axis");
  if (!member) throw new Error("Missing graded member");
  // The east section crosses the whole floor edge and the gable, whose south plane ends at the ridge.
  const cuts = after.sections[0]?.envelopeCuts ?? [];
  const floorCut = cuts.find((c) => c.envelopeId.endsWith("-floor"))?.to.height;
  const ridge = cuts.find((c) => c.envelopeId.endsWith("-east-gable") && c.planeId === "south")?.to.height;
  if (!floorCut || !ridge) throw new Error("showcase: G-057 needs the section cut through the floor and the gable ridge");
  return run(placed, [
    ...revision.commands,
    { type: "create_group", groupId, name: "G-057 Growing hall", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids: [...bodies.map((b) => b.partId), ...before.grids.map((g) => g.id), ...covers.map((c) => c.elementId), ...walls.map((w) => w.elementId)] },
    { type: "create_view", viewId, name: "Growing hall after regeneration", viewType: "elevation",
      crop: { min: { x: 0, y: -500 }, max: { x: member.runMm + 2000, y: 4500 } },
      props: { scale: 25, discipline: "architecture", groupDisplay: { [groupId]: "show" },
        section: { start: { x: member.a.x - 1000, y: member.a.y - 500 }, end: { x: member.b.x + 1000, y: member.a.y - 500 }, depthMm: 1000, direction: 1 } } },
    { type: "create_sheet", sheetId, number: "G-057", name: "ASSET GENERATION BASIS",
      discipline: "general", group: "Coordination", sortOrder: 815 },
    { type: "place_viewport", viewportId: "vp-g057-hall", sheetId, viewId, center: { x: 375, y: 300 } },
    { type: "create_text_note", itemId: "note-g057-asset-basis", ownerId: sheetId, at: { x: 41, y: 58 }, width: 660,
      paragraphs: [
        { runs: [{ text: "INITIAL DESIGN BASIS", bold: true }] },
        ...examples.map((r) => {
          const line = r.members[0], cut = r.sections[0]?.intersections[0]?.points[0];
          if (!line || !cut) throw new Error(`showcase: G-057 needs a member and a section cut for ${r.name}`);
          return { runs: [{ text: `${r.name} (${r.sourceUnit} source) · ${r.planBounds.max.x - r.planBounds.min.x} × ${r.planBounds.max.y - r.planBounds.min.y} mm. ${line.riseMm} mm rise over ${line.runMm} mm. Far section elevation ${cut.elevationMm} mm.` }] };
        }),
        { runs: [{ text: "The transfer depot remains reference-only. The growing hall uses two specified rectangular profiles." }] },
        { runs: [{ text: "REGENERATE IN PLACE", bold: true }] },
        { runs: [{ text: `Growing hall · The far end now sits at ${member.b.z} mm. The member rises ${member.riseMm} mm. Rebuilt members: ${revision.regenerated.length}. Held legs: ${revision.retained.length}. Both keep their original IDs.` }] },
        { runs: [{ text: "FLOOR, ROOF AND WALLS FROM GRID STATIONS", bold: true }] },
        { runs: [{ text: `A floor stepped around the northwest bay (top ${floorCut.topMm} mm). A shed roof over the west bay rises 5% to the east. The east bay has a gable of two declared roof planes that meet at a ridge on YM. At the X1 section the ridge underside is ${ridge.bottomMm} mm and its top ${ridge.topMm} mm. ${covers.length} native floor and roof elements and ${walls.length} perimeter envelope walls tied to the cover undersides.` }] },
        { runs: [{ text: "Run the asset-generation script example to regrade a saved member or try moving a locked leg. These studies do not check member strength." }] },
      ],
    },
  ]);
}
