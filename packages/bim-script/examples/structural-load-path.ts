/**
 * Structural load path: a two-beam frame, read back from the script.
 *
 * The script builds two W16x26 beams spanning 20 ft on four W10x33 columns
 * and 5 ft pad footings, under a 14 x 20 ft office floor deck that spans
 * between the beams. Then it reads the Structural add-on's gravity load path
 * with ctx.read("struct.load_path") and reports each beam's end reactions
 * and deflection, lists any beam whose live load is incomplete, and reports
 * each footing's load, the same numbers the beam, column
 * and footing fields show. A member with no counted load reports null, not a
 * zero nobody calculated. One service-level case (dead + live + equipment,
 * unfactored): check it before relying on it.
 *
 * Set `showcase` to true to read the Showcase frame instead (sheet S-301's
 * Beam Schedule shows the same deflections). To fit the 16 KB report limit,
 * the overview omits `end` when a beam's two rounded end reactions match (or
 * neither is counted) and identifies each footing by ID. Turn on
 * `footingDetails` to see each footing mark beside its load in a separate
 * report. Both views leave the Showcase unchanged.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- structural-load-path`.
 */
import { defineScript, units, building, type ScriptContext } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

interface Loads { readonly total: number }
interface LoadPath {
  readonly beams: readonly { readonly id: string; readonly label: string; readonly loadCounted: boolean; readonly startReaction: Loads; readonly endReaction: Loads; readonly maxDeflection?: number; readonly deflectionInputStatus: string }[];
  /** `load` is null when no column bears on the footing, or none that does carries a counted load. */
  readonly footings: readonly { readonly id: string; readonly label: string; readonly columnIds: readonly string[]; readonly load: Loads | null }[];
  readonly unsupportedBeamEnds: readonly unknown[];
  readonly problems: readonly string[];
  readonly basis: string;
}

/** Newtons to kips, for the report (the read gives forces in newtons and lengths in metres). */
const kips = (n: number) => Math.round((n / 4448.2216) * 100) / 100;

export default defineScript({
  kind: "layout",
  // The load path reads every level, member, deck, footing (a component) and equipment part, and the types
  // (element_type, part_type) members take their section, E and weight from.
  reads: { levels: true, kinds: ["level", "beam", "column", "slab", "component", "part", "part_type", "element_type", "organization", "service_catalog"] },
  parameters: {
    showcase: { type: "boolean", label: "Read the Showcase frame (S-301) instead of building a bay", default: false },
    footingDetails: { type: "boolean", label: "Showcase footing marks and loads without beam rows", default: false },
  },
  run(ctx, { showcase, footingDetails }) {
    ctx.note({ publicNote: showcase ? "Read the gravity load path of the existing frame. Nothing changes." : "Build a sample office bay to trace the floor load through its beams and columns to the footings." });
    if (!showcase) buildBay(ctx);

    // The gravity load path of the working model: the Showcase as saved, or the bay the script just built.
    const lp = ctx.read<LoadPath>("struct.load_path");
    if (!showcase || !footingDetails) {
      // On the Showcase overview, omit `end` when it matches `start` (including uncounted `null`) to stay within 16 KB.
      ctx.report("Beam reactions (kips)", lp.beams.map((b) => {
        const start = b.loadCounted ? kips(b.startReaction.total) : null;
        const end = b.loadCounted ? kips(b.endReaction.total) : null;
        return {
          beam: b.label,
          id: b.id,
          start,
          ...(!showcase || end !== start ? { end } : {}),
          ...(b.maxDeflection === undefined ? {} : { maxDeflectionIn: Math.round((b.maxDeflection / 0.0254) * 1000) / 1000 }),
        };
      }));
      // "Live incomplete": the deflection covers only the loads that are known.
      ctx.report("Beams with incomplete live load", lp.beams.filter((b) => b.deflectionInputStatus === "Live incomplete").map((b) => ({ beam: b.label, id: b.id })));
    }
    // Keep every load and stable ID within the shared 16 KB budget. Marks can repeat.
    ctx.report("Footing loads (kips)", lp.footings.flatMap((f) => f.load === null ? [] : [{
      ...(!showcase || footingDetails ? { footing: f.label } : {}),
      id: f.id,
      total: kips(f.load.total),
    }]));
    // One run's reports share 16 KB and those past it are left out, so list these once by id and show only the first problems.
    const unloaded = lp.footings.filter((f) => f.load === null);
    ctx.report("Footings with no load to report", {
      "No bearing column": unloaded.filter((f) => f.columnIds.length === 0).map((f) => f.id),
      "Its column carries no counted load": unloaded.filter((f) => f.columnIds.length > 0).map((f) => f.id),
    });
    ctx.report("Load path notes", { unsupportedBeamEnds: lp.unsupportedBeamEnds.length, problemCount: lp.problems.length, firstProblems: lp.problems.slice(0, showcase ? 5 : 10), basis: lp.basis });
    if (showcase) return;

    const reactions = lp.beams.map((b) => kips(b.startReaction.total + b.endReaction.total));
    ctx.label(`two-beam frame: ${lp.beams.length} beams carrying ${reactions.join(" and ")} kips onto ${lp.footings.length} footings, ${lp.unsupportedBeamEnds.length} unsupported ends`);
  },
});

/** Two beams on four columns and pad footings, under an office floor deck. */
function buildBay(ctx: ScriptContext): void {
  const ground = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const floor = building.level(ctx, { name: "Level 2", elevation: ft(12) });

  // Four columns on pad footings at the corners of a 20 x 14 ft bay.
  for (const [mark, x, y] of [["A1", 0, 0], ["B1", 20, 0], ["A2", 0, 14], ["B2", 20, 14]] as const) {
    building.footing(ctx, { level: ground, at: at(x, y), width: ft(5), thickness: units.in(18), mark: `F-${mark}` });
    building.column(ctx, { level: ground, at: at(x, y), topLevel: floor, section: "W10x33", mark: `C-${mark}` });
  }
  // Two beams on lines 1 and 2, and the floor deck spanning between them (90°: along y).
  const stiffness = units.of("stress", 29000, "ksi");
  building.beam(ctx, { level: floor, from: at(0, 0), to: at(20, 0), section: "W16x26", elasticModulus: stiffness, mark: "B-1" });
  building.beam(ctx, { level: floor, from: at(0, 14), to: at(20, 14), section: "W16x26", elasticModulus: stiffness, mark: "B-2" });
  building.floor(ctx, { level: floor, points: [at(0, 0), at(20, 0), at(20, 14), at(0, 14)], thickness: units.in(6), classId: "struct.floor_deck", spanDirectionDeg: 90, occupancy: "office_space" });
}
