/**
 * One explicit design-basis generator, exercised on two unrelated layouts.
 * Slots, grades and member sections are declared inputs, not guesses. These
 * synthetic models are coordination candidates, not engineering designs.
 * Run: npm run example -- asset-generation
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

type Basis = Parameters<typeof building.previewAssetBasis>[0];
const specified = { state: "specified", basis: `sha256:${"a".repeat(64)}` } as const;
const series = (axis: string, prefix: string, marks: readonly number[]) => marks.map((at, i) => ({ id: `${axis}${i}`, label: `${prefix}${i + 1}`, at }));

const greenhouse: Basis = {
  assetId: "sample-growing-hall", revision: "basis-one", name: "Growing hall and east service bay", unit: "m", datum: { mode: "local" },
  grid: { x: series("x", "G-X", [0, 4, 8, 12]), y: series("y", "G-Y", [0, 5, 10, 14]) },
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
};

const distribution: Basis = {
  assetId: "sample-transfer-depot", revision: "basis-one", name: "Transfer depot and west annex", unit: "ft", datum: { mode: "local" },
  grid: { x: series("x", "D-X", [56, 76, 106, 115]), y: series("y", "D-Y", [0, 24, 41, 52]) },
  zones: [
    { id: "depot", label: "Transfer depot", x0: "x1", x1: "x3", y0: "y0", y1: "y3", floor: 0, top: 18, reference: specified },
    { id: "annex", label: "West annex", x0: "x0", x1: "x1", y0: "y1", y1: "y2", floor: -0.5, top: 10, reference: specified },
  ],
  members: [
    { id: "loading-line", label: "Sloped loading line", a: { x: "x2", y: "y0", height: 11 }, b: { x: "x2", y: "y3", height: 11.13 }, section: { width: 0.5, depth: 0.75 }, reference: specified },
    { id: "brace", label: "Graded diagonal", a: { x: "x1", y: "y1", height: 6 }, b: { x: "x2", y: "y2", height: 10 }, section: { width: 0.375, depth: 0.5 }, reference: specified },
  ],
  sections: [{ id: "depot-cut", axis: "y", station: "y1" }],
};

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["grid", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Asset generation example", elevation: units.mm(0) });
    const status = [greenhouse, distribution].map((basis) => {
      const proof = building.previewAssetBasis(basis);
      const placed = building.placeAssetBasis(ctx, basis, { level, reviewedSha256: proof.sha256 });
      const slope = proof.members[0]?.slope;
      return `${proof.name}: ${proof.grids.length} datum lines, ${placed.placed.length} member bodies, first axis slope ${slope}, ${proof.provisional.length} provisional`;
    });
    const revised = { ...greenhouse, revision: "basis-two", zones: greenhouse.zones.map((zone) => zone.id === "service" ? { ...zone, top: 3.40 } : zone) };
    const diff = building.compareAssetBases(greenhouse, revised);
    ctx.report("Proposed revision, not applied", diff);
    const plan = documents.planView(ctx, { level, name: "Two design bases", scale: 100 });
    const sheet = documents.sheet(ctx, { number: "G-059", name: "Asset generation proof" });
    documents.place(ctx, sheet, plan, { x: units.mm(370), y: units.mm(310) });
    ctx.note({ publicNote: "Build the declared datum grids and rectangular member candidates for two synthetic asset bases." });
    ctx.label(status.join("; "));
  },
});
