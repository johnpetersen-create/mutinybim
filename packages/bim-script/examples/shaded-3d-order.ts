/**
 * Mats on a big floor, in a shaded 3D view on a sheet.
 *
 * Three equipment mats lie on a 60 x 40 ft floor. The floor reaches both
 * nearer and farther than each mat, and every mat still prints whole on top
 * of it: in a filled 3D view, what is nearer covers what is farther wherever
 * two faces overlap. The script renders the sheet, then proofs it. A
 * `faces_unordered` finding there would mean too many surfaces pass through
 * each other to put in order.
 *
 * Run it: `npm run example -- shaded-3d-order`, or paste it to an assistant
 * connected to the MutinyBIM tool server ("run this script").
 */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Clear of the Showcase campus.
const at = (x: number, y: number) => ({ x: ft(1900 + x), y: ft(2100 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const floor = building.floor(ctx, { level, points: [at(0, 0), at(60, 0), at(60, 40), at(0, 40)], thickness: inch(6), id: "mat-floor" });
    const mat = parts.part("Equipment mat", { type: "20 x 12 ft", category: "generic", hosting: "free" });
    mat.box({ length: ft(20), width: ft(12), height: inch(2) }, { x: ft(0), y: ft(0), base: ft(0) });
    ctx.edit({ type: "save_part_types", label: "Equipment mat", types: [{ typeId: "project.equipment-mat", definition: mat.build() }] });
    const mats = [at(14, 11), at(14, 29), at(44, 20)].map((p, i) =>
      equipment.place(ctx, { level, type: "project.equipment-mat", at: p, height: ft(0), rotationDeg: i === 2 ? 90 : 0, id: `equipment-mat-${i + 1}`, mark: `MT-${i + 1}` }).id);

    const view = documents.view3d(ctx, { name: "Mats from the south-west", lookFrom: "south_west", projection: "orthographic", showCropBox: false, fitElements: [floor, ...mats] });
    documents.setView(ctx, view, { visualStyle: "shaded_edges", discipline: "architecture" });
    const sheet = documents.sheet(ctx, { number: "A-951", name: "Equipment mats", discipline: "architecture" });
    documents.place(ctx, sheet, view, { x: units.mm(400), y: units.mm(300) }, 64);
    documents.renderSheet(ctx, sheet, { label: "Mats, shaded with edges", maxPx: 1400 });
    const proof = documents.proofSheet(ctx, sheet);
    ctx.report("Shaded view", { view, mats: mats.length, unordered: proof.counts.faces_unordered });
    ctx.note({ publicNote: "Three equipment mats on a floor, printed in a shaded 3D view with each mat whole." });
    ctx.label("Shaded 3D view of mats on a floor");
  },
});
