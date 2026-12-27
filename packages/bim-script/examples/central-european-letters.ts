/**
 * Czech, Polish and Hungarian text on a sheet: three small rooms named in
 * their own language on a plan, and a note below it. The room names and the
 * note keep every letter on the screen and in the printed PDF. The note's "≥"
 * prints too.
 *
 * Run it on the demo with `npm run example -- central-european-letters --showcase`,
 * then print sheet G-920.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const m = units.m;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: m(490 + x), y: m(490 + y) });
const ROOMS = ["KUCHYNĚ", "ŁAZIENKA", "ELŐSZOBA"];
const NOTE = "PŘÍČKA č. 3, výška ≥ 2600 mm. ŚCIANA nr 3. VÁLASZFAL, FŐBEJÁRAT.";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Name rooms and write a sheet note in Czech, Polish and Hungarian." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Letters", elevation: m(0) });
    const wall = { level, thickness: units.mm(150), height: m(2.6) };
    building.walls(ctx, { ...wall, points: [at(0, 0), at(12, 0), at(12, 3), at(0, 3)], closed: true });
    // One partition between two rooms, not a wall from each of them.
    for (const x of [4, 8]) building.walls(ctx, { ...wall, points: [at(x, 0), at(x, 3)] });
    ROOMS.forEach((name, i) => {
      building.room(ctx, { level, number: String(101 + i), name, outline: [at(i * 4, 0), at(i * 4 + 4, 0), at(i * 4 + 4, 3), at(i * 4, 3)] });
    });

    const plan = documents.planView(ctx, { level, name: "Room names", scale: 50, discipline: "architecture", crop: { from: at(-1, -1), to: at(13, 4) } });
    const sheet = documents.sheet(ctx, { number: "G-920", name: "Central European letters" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(300) });
    ctx.edit({ type: "create_text_note", ownerId: sheet, itemId: "letters-note", at: { x: 160, y: 380 }, width: 160, paragraphs: [{ runs: [{ text: NOTE }] }] });

    ctx.report("Text to find on the print", { sheet: "G-920", rooms: ROOMS, note: NOTE });
    ctx.label("Three rooms and a note in Czech, Polish and Hungarian on sheet G-920");
  },
});
