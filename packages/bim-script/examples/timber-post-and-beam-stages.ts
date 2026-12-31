/**
 * A small two-storey timber frame, built in four stages, and what each upper
 * post stands on.
 *
 * Counted by hand, so the answer can be checked: a 3,640 mm square with a
 * ground post on a footing at each corner (4), a beam along each side (4),
 * and five upper posts: U-1 to U-4 over the ground posts, and U-5 in the
 * middle of the south beam. Four stand on posts. One stands on a beam.
 *
 * `struct.column_on_beam` names B-S and warns you to check the transfer
 * beam and bearing seat. The gravity load path places counted loads from
 * U-5 on B-S at mid-span. By default these timber posts have no stated
 * weight, so U-5 contributes no self-weight; pass `loadPathStudy: true`
 * to give U-5 a catalogued `W8x31` section and read `struct.load_path`
 * as U-5's weight splits across B-S into TF-1 and TF-2. If several beams
 * meet the post base, the load path reports the ambiguity and withholds
 * the transfer. `struct.footing_unsupported` reports an error for a post
 * with nothing below. Neither rule reports a post on a post or a footing.
 *
 * Read the second report with care. The beams bear about 2 in. on the 105 mm
 * posts, and `struct.bearing_length` calls that short: its 3 in. default is
 * for precast concrete (ACI 318-19 16.2.6.2), not timber. The script
 * lists those findings and changes no setting. Check timber bearing against
 * your own code.
 *
 * Run locally with `npm run example -- timber-post-and-beam-stages`.
 */
import { building, checks, defineScript, schedule, units } from "@permitzip/bim-script";

const { m, mm } = units;

const BAY = 3640;
const POST = 105;
const BEAM_DEPTH = 240;

interface TransferLoadPath {
  readonly beams: readonly {
    readonly id: string;
    readonly loadCounted: boolean;
    readonly pointLoads: readonly { readonly from: string; readonly load: number; readonly at: number; readonly loadCase: string }[];
    readonly startReaction: { readonly total: number };
    readonly endReaction: { readonly total: number };
  }[];
  readonly columns: readonly {
    readonly id: string;
    readonly bearsOn: { readonly kind: string; readonly id: string; readonly station?: number } | null;
    readonly loadCounted: boolean;
    readonly load: { readonly total: number };
  }[];
  readonly footings: readonly {
    readonly id: string;
    readonly label: string;
    readonly load: { readonly total: number } | null;
  }[];
}

const lbf = (newtons: number) => Math.round(units.in_(units.of("force", newtons, "N"), "lbf") * 100) / 100;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "column", "component", "construction_stage", "wall", "slab", "part", "part_type", "element_type", "organization", "service_catalog"] },
  parameters: {
    loadPathStudy: { type: "boolean", label: "Give U-5 a W8x31 section and read struct.load_path", default: false },
  },
  notes: { publicNote: "A two-storey timber frame in four stages, with a list of what each upper post stands on." },
  run(ctx, { loadPathStudy }) {
    // Far from anything else, so it also runs on a model that already has a building (the Showcase).
    const at = (x: number, y: number) => ({ x: mm(220_000 + x), y: mm(y) });
    const ground = building.level(ctx, { name: "Timber Level 1", elevation: m(0) });
    const upper = building.level(ctx, { name: "Timber Level 2", elevation: m(2.8) });

    const corners = [[0, 0], [BAY, 0], [BAY, BAY], [0, BAY]] as const;
    const marks = new Map<string, string>();
    const named = (id: string, mark: string) => { marks.set(id, mark); return id; };

    const footings = corners.map(([x, y], i) =>
      building.footing(ctx, { level: ground, at: at(x, y), width: mm(600), thickness: mm(300), mark: `TF-${i + 1}` }));
    const groundPosts = corners.map(([x, y], i) => named(
      building.column(ctx, { level: ground, topLevel: upper, topOffset: mm(-BEAM_DEPTH), at: at(x, y), width: mm(POST), depth: mm(POST), columnMaterial: "timber", mark: `P-${i + 1}` }), `P-${i + 1}`));
    const beams = corners.map(([x, y], i) => {
      const [x2, y2] = corners[(i + 1) % corners.length] ?? corners[0];
      const mark = `B-${["S", "E", "N", "W"][i]}`;
      return named(building.beam(ctx, { level: upper, from: at(x, y), to: at(x2, y2), width: mm(POST), depth: mm(BEAM_DEPTH), mark }), mark);
    });
    const upperPosts = [...corners, [BAY / 2, 0] as const].map(([x, y], i) => named(
      building.column(ctx, {
        level: upper,
        at: at(x, y),
        height: m(2.6),
        ...(loadPathStudy && i === 4 ? { section: "W8x31" } : { width: mm(POST), depth: mm(POST), columnMaterial: "timber" as const }),
        mark: `U-${i + 1}`,
      }), `U-${i + 1}`));

    // Each stage starts when the one before it is finished.
    let before: string | undefined;
    const stages = ([["Timber footings", footings], ["Timber ground posts", groundPosts], ["Timber floor beams", beams], ["Timber upper posts", upperPosts]] as const).map(([name, elementIds]) => {
      before = schedule.addStage(ctx, { name, elementIds, ...(before ? { dependencies: [{ predecessorId: before, type: "FS" as const }] } : {}) });
      return { stage: name, members: elementIds.length };
    });

    const markOf = (id: string) => marks.get(id) ?? id;
    const frame = new Set([...groundPosts, ...beams, ...upperPosts]);
    const found = checks.clashes(ctx, { onlyRules: ["struct.footing_unsupported", "struct.column_on_beam"] }).filter((f) => f.elementIds.some((id) => frame.has(id)));
    // No finding means a footing or a post is below. Here every footing is under a ground post, so it is a post.
    const standing = upperPosts.map((id) => {
      const finding = found.find((f) => f.elementIds.some((elementId) => elementId === id));
      const under = finding?.elementIds.filter((e) => e !== id).map(markOf) ?? [];
      return { post: markOf(id), standsOn: !finding ? "a post" : under.length > 0 ? `beam ${under.join(" and ")}` : "nothing" };
    });
    ctx.report("What each upper post stands on", {
      stages,
      posts: standing,
      onPosts: standing.filter((p) => p.standsOn === "a post").length,
      onBeams: standing.filter((p) => p.standsOn.startsWith("beam")).length,
      onNothing: standing.filter((p) => p.standsOn === "nothing").length,
      findings: found.map((f) => `${f.severity}: ${f.message}`),
    });
    const seats = checks.clashes(ctx, { onlyRules: ["struct.bearing_length"] }).filter((f) => f.elementIds.some((id) => frame.has(id)));
    ctx.report("Beam seats, by a precast concrete rule (not timber)", { findings: seats.length, messages: seats.map((f) => f.message) });
    if (loadPathStudy) {
      const lp = ctx.read<TransferLoadPath>("struct.load_path");
      const postId = upperPosts[4] ?? "";
      const beamId = beams[0] ?? "";
      const footingSet = new Set(footings);
      const post = lp.columns.find((c) => c.id === postId);
      const southBeam = lp.beams.find((b) => b.id === beamId);
      ctx.report("Transfer load path (U-5 on B-S)", {
        bearsOn: post?.bearsOn ? { kind: post.bearsOn.kind, member: markOf(post.bearsOn.id), stationM: post.bearsOn.station ?? null } : null,
        postLoadLbf: post?.loadCounted ? lbf(post.load.total) : null,
        beamPointLoads: (southBeam?.pointLoads ?? []).map((p) => ({ from: p.from, loadCase: p.loadCase, loadLbf: lbf(p.load), atM: p.at })),
        beamReactionsLbf: southBeam?.loadCounted ? { start: lbf(southBeam.startReaction.total), end: lbf(southBeam.endReaction.total) } : null,
        footingLoadsLbf: lp.footings.filter((f) => footingSet.has(f.id)).map((f) => ({ footing: f.label, totalLbf: f.load ? lbf(f.load.total) : null })),
      });
    }
    ctx.label("Build a staged timber frame and list what its upper posts stand on");
  },
});
