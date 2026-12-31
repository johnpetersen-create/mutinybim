/**
 * One explicit design-basis generator, exercised on two unrelated layouts.
 * Slots, grades, member sections, floor and roof outlines, roof planes and envelope walls are declared inputs, not guesses. These
 * synthetic models are coordination candidates, not engineering designs.
 * Run: npm run example -- asset-generation
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

type Basis = Parameters<typeof building.previewAssetBasis>[0];
const specified = { state: "specified", basis: `sha256:${"a".repeat(64)}` } as const;
// Start both layouts southwest of the Showcase building, in each basis's own units.
const originFt = -1000;
const series = (unit: "m" | "ft", axis: string, prefix: string, marks: readonly number[]) => {
  const start = units.in_(units.ft(originFt), unit);
  return marks.map((at, i) => ({ id: `${axis}${i}`, label: `${prefix}${i + 1}`, at: start + at }));
};

const greenhouse: Basis = {
  assetId: "sample-growing-hall", revision: "basis-one", name: "Growing hall and east service bay", unit: "m", datum: { mode: "local" },
  grid: { x: series("m", "x", "G-X", [0, 4, 8, 12]), y: series("m", "y", "G-Y", [0, 5, 10, 14]) },
  zones: [
    { id: "hall", label: "Growing hall", x0: "x0", x1: "x3", y0: "y0", y1: "y2", floor: 0, top: 4.4, reference: specified },
    { id: "service", label: "East service bay", x0: "x2", x1: "x3", y0: "y2", y1: "y3", floor: 0.1, top: 3.2, reference: specified },
  ],
  members: [
    { id: "grade", label: "Graded edge member", a: { x: "x0", y: "y2", height: 3 }, b: { x: "x3", y: "y2", height: 2.928 }, section: { width: 0.16, depth: 0.22 }, reference: specified },
    { id: "leg", label: "End leg", a: { x: "x1", y: "y2", height: 0 }, b: { x: "x1", y: "y2", height: 2.976 }, section: { width: 0.20, depth: 0.24 }, reference: specified },
    { id: "carrier", label: "Future service carrier", a: { x: "x2", y: "y2", height: 2.8 }, b: { x: "x2", y: "y3", height: 2.8 }, reference: { state: "provisional", why: "Waiting for the equipment interface" } },
  ],
  sections: [{ id: "hall-cut", axis: "x", station: "x1" }],
  // A floor notched around the service bay, and one shed cover over the hall rising 5 % to the east.
  envelopes: [
    { id: "hall-floor", label: "Notched hall floor", surface: "floor", top: 0.1, thickness: 0.15, reference: specified,
      outline: [{ x: "x0", y: "y0" }, { x: "x3", y: "y0" }, { x: "x3", y: "y3" }, { x: "x2", y: "y3" }, { x: "x2", y: "y2" }, { x: "x0", y: "y2" }] },
    { id: "hall-cover", label: "Hall shed roof", surface: "shed_cover", underside: 3.6, thickness: 0.2, reference: specified,
      grade: { axis: "x", toward: "positive", rise: 0.05 },
      outline: [{ x: "x0", y: "y0" }, { x: "x3", y: "y0" }, { x: "x3", y: "y2" }, { x: "x0", y: "y2" }] },
  ],
  // Perimeter walls around the hall cover standing on the hall floor and rising to the sloped shed underside.
  envelopeWalls: [
    { id: "hall-shell", label: "Hall perimeter wall", envelope: "hall-cover", edges: "all", thickness: 0.2,
      base: { envelope: "hall-floor" }, top: { cover: "hall-cover" }, reference: specified },
  ],
};

const distribution: Basis = {
  assetId: "sample-transfer-depot", revision: "basis-one", name: "Transfer depot and west annex", unit: "ft", datum: { mode: "local" },
  grid: { x: series("ft", "x", "D-X", [56, 76, 106, 115]), y: series("ft", "y", "D-Y", [0, 24, 41, 52]) },
  zones: [
    { id: "depot", label: "Transfer depot", x0: "x1", x1: "x3", y0: "y0", y1: "y3", floor: 0, top: 18, reference: specified },
    { id: "annex", label: "West annex", x0: "x0", x1: "x1", y0: "y1", y1: "y2", floor: -0.5, top: 10, reference: specified },
  ],
  members: [
    { id: "loading-line", label: "Sloped loading line", a: { x: "x2", y: "y0", height: 11 }, b: { x: "x2", y: "y3", height: 11.13 }, section: { width: 0.5, depth: 0.75 }, reference: specified },
    { id: "brace", label: "Graded diagonal", a: { x: "x1", y: "y1", height: 6 }, b: { x: "x2", y: "y2", height: 10 }, section: { width: 0.375, depth: 0.5 }, reference: specified },
  ],
  sections: [{ id: "depot-cut", axis: "y", station: "y1" }],
  // A gable over the depot as two declared roof planes. The ridge sits on D-Y2, 24 ft from the south eave and 28 ft
  // from the north one, so the south plane is steeper: 24 × 0.35 = 28 × 0.30 = 8.4 ft, and both meet at the ridge.
  envelopes: [
    { id: "depot-roof", label: "Depot gable roof", surface: "multi_plane_cover", underside: 16, thickness: 0.75, reference: specified,
      outline: [{ x: "x1", y: "y0" }, { x: "x3", y: "y0" }, { x: "x3", y: "y3" }, { x: "x1", y: "y3" }],
      planes: [
        { id: "south", outline: [{ x: "x1", y: "y0" }, { x: "x3", y: "y0" }, { x: "x3", y: "y1" }, { x: "x1", y: "y1" }], grade: { axis: "y", toward: "positive", rise: 0.35 } },
        { id: "north", outline: [{ x: "x1", y: "y1" }, { x: "x3", y: "y1" }, { x: "x3", y: "y3" }, { x: "x1", y: "y3" }], grade: { axis: "y", toward: "negative", rise: 0.3 } },
      ] },
  ],
  // Gable perimeter walls along all four depot roof edges: the east and west walls peak at the D-Y2 ridge.
  envelopeWalls: [
    { id: "depot-shell", label: "Depot gable wall", envelope: "depot-roof", edges: "all", thickness: 0.75,
      base: 0, top: { cover: "depot-roof" }, reference: specified },
  ],
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["grid", "part", "part_type", "organization", "slab", "architecture.roof", "wall"] },
  parameters: {
    initialOnly: { type: "boolean", label: "Save the initial candidate without regrading it", default: false },
    regenerateOnly: { type: "boolean", label: "Regrade just one member on the saved candidate", default: false },
    tryLocked: { type: "boolean", label: "Control: try to move a held frame leg", default: false },
  },
  run(ctx, { initialOnly, regenerateOnly, tryLocked }) {
    if (initialOnly && regenerateOnly) throw new Error("Choose either initial placement or a saved-candidate regeneration.");
    if (tryLocked && !regenerateOnly) throw new Error("The held-frame control runs only on a saved candidate.");
    const levelId = "asset-generation-sample-level";
    const level = regenerateOnly ? levelId : building.level(ctx, { id: levelId, name: "Asset generation example", elevation: units.mm(0) });
    const status = regenerateOnly ? [] : [greenhouse, distribution].map((basis) => {
      const proof = building.previewAssetBasis(basis);
      const placed = building.placeAssetBasis(ctx, basis, { level, reviewedSha256: proof.sha256 });
      const slope = proof.members[0]?.slope;
      const cuts = proof.sections.flatMap((cut) => cut.envelopeCuts ?? []);
      if (cuts.length) ctx.report(`${proof.name}: where the section crosses its floors and roofs`, cuts);
      const wallCuts = proof.sections.flatMap((cut) => cut.envelopeWallCuts ?? []);
      if (wallCuts.length) ctx.report(`${proof.name}: where the section crosses its envelope walls`, wallCuts);
      const covers = placed.envelopes.length ? `, ${placed.envelopes.length} floors and roofs` : "";
      const walls = placed.walls.length ? `, ${placed.walls.length} envelope walls` : "";
      return `${proof.name}: ${proof.grids.length} datum lines, ${placed.placed.length} member bodies${covers}${walls}, first axis slope ${slope}, ${proof.provisional.length} provisional`;
    });
    if (!initialOnly) {
      // Regrade the stated member only. The leg and annex are explicitly held.
      const regraded: Basis = { ...greenhouse, revision: "basis-regraded", members: greenhouse.members.map((m) =>
        m.id === "grade" ? { ...m, b: { ...m.b, height: 2.9 } } :
        tryLocked && m.id === "leg" ? { ...m, b: { ...m.b, height: 3.12 } } : m) };
      const regenerated = building.placeAssetBasis(ctx, regraded, { level, reviewedSha256: building.previewAssetBasis(regraded).sha256,
        previous: greenhouse, locked: ["sample-growing-hall-zone-service", "sample-growing-hall-member-leg"] });
      ctx.report("Native regeneration", { regenerated: regenerated.regenerated, retained: regenerated.retained, locked: regenerated.locked });
      status.push(`regraded ${regenerated.regenerated.length} member, kept ${regenerated.retained.length} unchanged`);
    }
    const revised = { ...greenhouse, revision: "basis-two", zones: greenhouse.zones.map((zone) => zone.id === "service" ? { ...zone, top: 3.40 } : zone) };
    const diff = building.compareAssetBases(greenhouse, revised);
    ctx.report("Proposed revision, not applied", diff);
    if (!regenerateOnly) {
      // Leave 10 ft around the outermost grid lines for their labels.
      const corner = (x: number, y: number) => ({ x: units.ft(originFt + x), y: units.ft(originFt + y) });
      const plan = documents.planView(ctx, {
        level, name: "Two design bases", scale: 75, viewTop: units.ft(15),
        crop: { from: corner(-10, -10), to: corner(125, 62) },
      });
      const sheet = documents.sheet(ctx, { number: "G-060", name: "Asset generation proof" });
      documents.place(ctx, sheet, plan, { x: units.mm(370), y: units.mm(310) });
    }
    ctx.note({ publicNote: regenerateOnly ? "Regenerate only the reviewed candidate member. Retain the datum lines, leg and annex." :
      "Build the declared datum grids, rectangular member candidates, notched floor, shed roof, two-plane gable roof and envelope perimeter walls for two synthetic asset bases." });
    ctx.label(status.join("; "));
  },
});
