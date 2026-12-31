// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { ELEMENT_ID_MAX_LENGTH } from "./ids";
import { formatLengthImperial } from "./parts";
import { formatSharedFt } from "./site";
import { ANCHOR_EDGE_ZONE_MM, supportAnchorPoints, type AnchorPoint, type AnchorPointSet } from "./anchor-points";
import type { FieldResolverDef } from "./fields/resolver";
import type { ViewGraphicsContext, ViewGraphicsRow } from "./layout/view-graphics-point";
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "./types";

/**
 * Anchor points on drawings, worked out from the model each time they print,
 * never typed in: the `anchor_points` field lists a support's holes for a
 * field block (`{anchor_points}` with the support as its subject), and the
 * `anchor_points` view graphics row rings and numbers them on a plan whose
 * view stores `anchorPoints: {}`. Move the support, its rods or the slab and
 * both follow. The same read as `supportAnchorPoints` and `routes.anchorPoints`.
 */

/** The field path a block or tag reads a support's anchor points by. */
export const ANCHOR_POINTS_FIELD = "anchor_points";
/** Keep the actual distances in the live field, including after model reload.
 * Field segments accept letters, digits and underscores. Use the round-trip
 * decimal spelling in mm so a hole on a boundary never changes sides. */
function zoneSegment(mm: number): string {
  if (!Number.isFinite(mm) || mm < 0) throw new RangeError("Expected a nonnegative anchor distance in mm.");
  return String(mm).replace(".", "_").replace("e-", "em").replace("e+", "ep");
}

export function anchorPointsFieldPath(edgeZoneMm = ANCHOR_EDGE_ZONE_MM, beamZoneMm = ANCHOR_EDGE_ZONE_MM, minSlabCoverMm = 0): string {
  if (edgeZoneMm === ANCHOR_EDGE_ZONE_MM && beamZoneMm === ANCHOR_EDGE_ZONE_MM && minSlabCoverMm === 0) return ANCHOR_POINTS_FIELD;
  const base = `${ANCHOR_POINTS_FIELD}.edgeMm${zoneSegment(edgeZoneMm)}.beamMm${zoneSegment(beamZoneMm)}`;
  return minSlabCoverMm === 0 ? base : `${base}.coverMm${zoneSegment(minSlabCoverMm)}`;
}

function fieldZones(path: string) {
  if (path === ANCHOR_POINTS_FIELD) return {};
  if (!path.startsWith("anchor_points.")) return null;
  const match = /^anchor_points\.edgeMm([0-9_emp]+)\.beamMm([0-9_emp]+)(?:\.coverMm([0-9_emp]+))?$/.exec(path);
  if (!match?.[1] || !match[2]) return null;
  const read = (s: string) => Number(s.replace("_", ".").replace("em", "e-").replace("ep", "e+"));
  const edgeZoneMm = read(match[1]);
  const beamZoneMm = read(match[2]);
  const minSlabCoverMm = match[3] !== undefined ? read(match[3]) : 0;
  if (!Number.isFinite(edgeZoneMm) || !Number.isFinite(beamZoneMm) || !Number.isFinite(minSlabCoverMm) || anchorPointsFieldPath(edgeZoneMm, beamZoneMm, minSlabCoverMm) !== path) return null;
  return { edgeZoneMm, beamZoneMm, ...(minSlabCoverMm > 0 ? { minSlabCoverMm } : {}) };
}

/** The view setting (`ViewProps`) that turns the rings on. */
export const ANCHOR_POINTS_HINTS_KEY = "anchorPoints";

type Elements = Readonly<Record<string, BimElement>>;

/** The model a field or graphics row reads, from its elements (the anchor read looks at nothing else). */
function modelOf(elements: Elements): ModelState {
  return { modelId: "anchor-points", revision: 0 as Revision, elements, connections: [], settings: DEFAULT_SETTINGS };
}

function flagText(p: AnchorPoint): string {
  return p.flags.length ? p.flags.join(", ").replace(/_/g, " ").toUpperCase() : "clear";
}

/** One line per hole of a support, numbered A1, A2, … as the plan rings them, then any rod with nothing above it. */
export function anchorPointLines(set: AnchorPointSet): string[] {
  const lines = set.points.map((p, i) => {
    const spec = [
      p.anchorType ? `anchor ${p.anchorType}` : null,
      p.embedmentMm !== undefined ? `${formatLengthImperial(p.embedmentMm)} embedment` : null,
    ].filter(Boolean).join(", ");
    const overNote = p.embedmentWarning
      ? ` (exceeds ${formatLengthImperial(p.hostSlabThicknessMm)} slab; geometric check only)`
      : "";
    return (
      `A${i + 1}  ${p.id}: ` +
      (p.openingDistanceMm === 0 && p.beamId === null
        ? `DO NOT DRILL at opening in ${p.hostSlabId}`
        : `drill ${formatLengthImperial(p.at.z)} el. into ${p.beamId ? `beam ${p.beamId}` : p.hostSlabId}`) +
      (spec ? `; ${spec}` : "") +
      `; site E ${formatSharedFt(p.site.eastWest)} ft, N ${formatSharedFt(p.site.northSouth)} ft; ` +
      `${formatLengthImperial(p.dropMm)} rod drop; ${formatLengthImperial(p.edgeDistanceMm)} to slab edge; ` +
      `${p.beamDistanceMm === null ? "no beam under this slab" : `${formatLengthImperial(p.beamDistanceMm)} to beam face`}; ${flagText(p)}${overNote}.`
    );
  });
  for (const u of set.unhosted) lines.push(`${u.id}: ${u.reason} Not exported.`);
  return lines;
}

/** `{anchor_points}` on a placed part: its holes, one per line, read from the model now. Empty on anything else. */
export const ANCHOR_POINTS_FIELD_RESOLVER: FieldResolverDef = {
  id: "anchor_points",
  resolveRank: 40,
  listRank: 80,
  // Not listed for tag and column pickers: it is a block's multi-line list, not a one-value field.
  paths: [],
  resolvable: (path) => fieldZones(path) !== null,
  computedBare: new Set([ANCHOR_POINTS_FIELD]),
  resolve(elements, elementId, path) {
    const zones = fieldZones(path);
    if (!zones) return null;
    const part = elements[elementId];
    if (part?.kind !== "part") return { value: null, text: "" };
    const lines = anchorPointLines(supportAnchorPoints(modelOf(elements), { supportIds: [elementId], ...zones }));
    if (part.supportedRunId && lines.length) lines.unshift(`${part.mark || part.id} carries ${part.supportedRunId}.`);
    const text = lines.join("\n");
    return { value: text || null, text };
  },
};

const hintsSchema = z
  .object({
    /** Only these supports; absent: every support the view draws. */
    supportIds: z.array(z.string().min(1).max(ELEMENT_ID_MAX_LENGTH)).max(500).optional(),
  })
  .strict();

/** Ring radius and label size on paper, mm. */
const RING_MM = 1.5;
const LABEL_MM = 2.5;

/** Ring and number every hole of the supports the view shows (or the ones it names). */
export function drawAnchorPoints(ctx: Pick<ViewGraphicsContext, "model" | "view" | "shown" | "toPaper" | "prims">, hints: unknown): number {
  if (ctx.view.viewType !== "floor_plan" && ctx.view.viewType !== "ceiling_plan") return 0;
  const parsed = hintsSchema.safeParse(hints);
  if (!parsed.success) return 0;
  const named = parsed.data.supportIds;
  const ids = named ?? [...ctx.shown.values()].filter((p) => p.supportedRunId !== undefined).map((p) => p.id);
  if (ids.length === 0) return 0;
  const set = supportAnchorPoints(ctx.model, { supportIds: [...new Set(ids)].sort() });
  let n = 0;
  const bySupport = new Map<string, number>();
  for (const p of set.points) {
    const i = bySupport.get(p.supportId) ?? 0;
    bySupport.set(p.supportId, i + 1);
    const at = ctx.toPaper({ x: p.at.x, y: p.at.y });
    // Odd numbers to the left of the ring, even to the right, so a pair of rods never share a label.
    const left = i % 2 === 0;
    ctx.prims.push(
      { kind: "circle", at, r: RING_MM, pen: "wide" },
      { kind: "text", at: { x: at.x + (left ? -RING_MM - 0.8 : RING_MM + 0.8), y: at.y + LABEL_MM / 3 }, text: `A${i + 1}`, size: LABEL_MM, anchor: left ? "end" : "start" },
    );
    n++;
  }
  return n;
}

/** The row that rings anchor points on a plan. Off unless the view stores `anchorPoints`. */
export const ANCHOR_POINTS_VIEW_GRAPHICS: ViewGraphicsRow = {
  id: "anchor_points",
  label: "Anchor drill points",
  hintsKey: ANCHOR_POINTS_HINTS_KEY,
  order: 60,
  hintsSchema,
  draw: (ctx, hints) => {
    if (hints === undefined) return;
    drawAnchorPoints(ctx, hints);
  },
};
