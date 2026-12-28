// SPDX-License-Identifier: Apache-2.0
/**
 * Structural pieces drawn in detail, placed from the library.
 *
 * Lists the structural visual assets, then frames one bay of floor with them:
 * a glulam beam, I-joists hung from it, and a post on a post base. Each piece
 * is a built-in part. In 3D it is drawn in detail from its own sizes, so a
 * longer joist is longer and its holes stay round. Its plain body is what
 * checks, quantities, drawings and exports read.
 *
 * The library's hanger is for a narrower joist. This saves a wider one as a
 * type of its own, and `rendering.attachLibraryAsset` checks the detail fits
 * it. It then asks for a post cap's detail on that hanger, which is refused.
 *
 * Every piece is a generic illustration. Nothing here is designed.
 * Run it: `npm run example -- structural-visual-assets`.
 */
import { building, defineScript, equipment, parts, rendering, units } from "@permitzip/bim-script";

const inch = units.in;
const ft = units.ft;
// Far outside the Showcase campus and the other examples.
const X0 = 2900;
const Y0 = 2600;
const JOIST_DEPTH = 11.875;
const BEAM = { width: 5.125, depth: 13.5 };
const BEAM_TOP = 48;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type"] },
  parameters: { joists: { type: "number", integer: true, default: 5, min: 2, max: 12, label: "How many joists" } },
  notes: { publicNote: "Place one synthetic bay of floor framing from the structural visual library." },
  run(ctx, { joists }) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const at = (xIn: number, yIn: number) => ({ x: inch(X0 * 12 + xIn), y: inch(Y0 * 12 + yIn) });
    const put = (type: string, xIn: number, yIn: number, zIn: number, rotationDeg = 0, values: Record<string, number> = {}) =>
      equipment.place(ctx, { level, type, at: at(xIn, yIn), height: inch(zIn), rotationDeg, values, discipline: "structure" }).id;
    const mm = (n: number) => units.in_(inch(n), "mm");

    // What there is, by component. No mesh is made to list them.
    const library = rendering.visualAssets(ctx, { domain: "structural" }).filter((a) => a.partTypeId);
    const count: Record<string, number> = {};
    for (const a of library) count[a.category ?? "Other"] = (count[a.category ?? "Other"] ?? 0) + 1;
    const find = (query: string) => {
      const found = library.find((a) => a.name === query)?.partTypeId;
      if (!found) throw new Error(`The library has no ${query}. Turn on the structural add-on.`);
      return found;
    };

    // A hanger for a joist 2 1/2 in. wide: the library's own hanger at another size.
    const narrow = parts.starterTypes(ctx, "Joist hanger").find((t) => t.id === find("Joist hanger"));
    if (!narrow) throw new Error("The starter library has no joist hanger.");
    const wide = "example:i-joist-hanger@1";
    ctx.edit({ type: "save_part_types", types: [{ typeId: wide, definition: { ...narrow.definition, typeName: "Joist hanger, I-joist", typeValues: { ...narrow.definition.typeValues, width: mm(2.5625), height: mm(11.25) } } }] });
    rendering.attachLibraryAsset(ctx, wide, "structural.joist_hanger");

    let refused = "";
    try {
      rendering.attachLibraryAsset(ctx, wide, "structural.post_cap");
    } catch (error) {
      refused = error instanceof Error ? error.message : String(error);
    }

    const span = (joists - 1) * 16 + 12, run = 10 * 12;
    const placed = [put(find("Glulam beam"), 0, 0, BEAM_TOP - BEAM.depth, 0, { length: mm(span) })];
    for (let i = 0; i < joists; i++) {
      const x = 6 + i * 16;
      placed.push(put(find("I-joist"), x, BEAM.width / 2, BEAM_TOP - JOIST_DEPTH, 90, { length: mm(run) }));
      placed.push(put(wide, x, BEAM.width / 2, BEAM_TOP - JOIST_DEPTH, 90));
    }
    // A post under each end, clear of the concrete on its base.
    for (const x of [6, span - 6]) {
      placed.push(put(find("Standoff post base"), x, 0, 0));
      placed.push(put(find("Solid timber post"), x, 0, 1, 0, { height: mm(BEAM_TOP - BEAM.depth - 1) }));
    }

    ctx.report("Structural pieces by category", count);
    ctx.report("Refused", refused);
    ctx.report("Placed", { parts: placed.length, joists });
    ctx.label(`${joists} I-joists hung from a glulam beam on two posts`);
  },
});
