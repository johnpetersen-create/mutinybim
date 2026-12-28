import { outlineGeometry, pointInPolygon, segmentsCross, type Vec2 } from "@permitzip/bim-kernel";
import { type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffValue, type HandoffSnapshot, type HandoffValue } from "./handoff-evidence";
import { hasFlowRows, materialFlow, MAX_ZONES, type MaterialFlowRoute, type MaterialFlowZone } from "./kit-material-flow";

interface Candidate {
  readonly id: string;
  readonly path: MaterialFlowRoute["path"];
}
export interface MaterialFlowAlternativesSpec {
  readonly expected?: HandoffSnapshot;
  readonly zones: readonly MaterialFlowZone[];
  readonly direction: { readonly from: string; readonly to: string };
  /** ID of the explicitly named native zone whose single same-level outline is the plan boundary. */
  readonly corridorZoneId: string;
  readonly assumption: string;
  /** Caller-supplied positive plan distance to the outline or its holes, not an aisle-width requirement. */
  readonly minimumEdgeMargin: Measure;
  readonly alternatives: readonly [Candidate, Candidate];
}
type AlternativeState = "meets_edge_margin" | "below_edge_margin" | "contacts_or_exits_boundary" | "directed_endpoints_unresolved" | "corridor_unread";
interface AlternativeReview {
  readonly id: string;
  readonly state: AlternativeState;
  readonly declaredPlanLength: HandoffValue<"length">;
  readonly minimumObservedMargin: HandoffValue<"length"> | null;
  readonly closest: { readonly leg: number; readonly boundary: "outline" | "hole"; readonly edge: number; readonly hole?: number } | null;
}
export interface MaterialFlowAlternativesReview {
  readonly schema: "material-flow-alternatives/1";
  readonly purpose: "directed_plan_geometry_only";
  readonly snapshot: HandoffSnapshot;
  readonly direction: MaterialFlowAlternativesSpec["direction"];
  readonly corridorZoneId: string;
  readonly assumption: string;
  readonly minimumEdgeMargin: HandoffValue<"length">;
  readonly alternatives: readonly AlternativeReview[];
}

type Boundary = NonNullable<AlternativeReview["closest"]>;
const mm = (value: number): HandoffValue<"length"> => ({ kind: "length", unit: "mm", value });

/** Review directed route alternatives against one saved native outline, without proposing edits. */
export function compareMaterialFlowAlternatives(ctx: ScriptContext, input: MaterialFlowAlternativesSpec): MaterialFlowAlternativesReview {
  const minimum = handoffValue(input.minimumEdgeMargin, "length", "mm");
  if (!minimum || minimum.value <= 0 || typeof input.assumption !== "string" || !input.assumption.trim() || input.assumption.length > 240 ||
    !hasFlowRows(input.alternatives, 2) || input.alternatives.length !== 2 || new Set(input.alternatives.map((row) => row.id)).size !== 2 ||
    !hasFlowRows(input.zones, MAX_ZONES) || !input.zones.some((zone) => zone.id === input.corridorZoneId)) {
    throw new ScriptRunError("Name two alternatives, one corridor zone, a positive plan edge margin and a short assumption stating what the outline represents.");
  }
  const native = materialFlow(ctx, { expected: input.expected, zones: input.zones, equipment: [],
    routes: input.alternatives.map((candidate) => ({ ...candidate, ...input.direction })) });
  const corridor = native.zones.find((zone) => zone.id === input.corridorZoneId);
  if (!corridor) throw new ScriptRunError(`The saved plan returned no zone "${input.corridorZoneId}". Give corridorZoneId the id of one of your zones.`);
  const from = native.zones.find((zone) => zone.id === input.direction.from);
  const to = native.zones.find((zone) => zone.id === input.direction.to);
  const point = ({ x, y }: (typeof native.routes)[number]["path"][number]): Vec2 => ({ x: x.value, y: y.value });
  const region = corridor.regions.length === 1 && corridor.levelId && corridor.levelId === from?.levelId && corridor.levelId === to?.levelId
    ? corridor.regions[0] : undefined;
  const alternatives = native.routes.map((route): AlternativeReview => {
    const base = { id: route.id, declaredPlanLength: route.declaredPlanLength, minimumObservedMargin: null, closest: null } as const;
    if (route.state !== "endpoints_in_named_zones") return { ...base, state: "directed_endpoints_unresolved" };
    if (!region) return { ...base, state: "corridor_unread" };
    const outline = region.outline.map(point);
    const holes = region.holes.map((hole) => hole.map(point));
    const path = route.path.map(point);
    if (path.some((p) => !pointInPolygon(p, outline, 0) || holes.some((hole) => pointInPolygon(p, hole, 0)))) {
      return { ...base, state: "contacts_or_exits_boundary" };
    }
    let distance = Number.POSITIVE_INFINITY;
    let closest: Boundary | null = null;
    // In a plane, disjoint segments attain their minimum at an endpoint of one
    // of the two, including parallel segments. Proper intersections have zero margin.
    const loops = [outline, ...holes];
    for (const [leg, b] of path.entries()) {
      const a = path[leg - 1];
      if (!a) continue;
      for (const [ring, boundary] of loops.entries()) for (const [edge, c] of boundary.entries()) {
        const d = boundary[(edge + 1) % boundary.length];
        if (!d) continue;
        const here = segmentsCross(a, b, c, d) ? 0 : Math.min(
          outlineGeometry.distanceToOutline(a, [c, d]), outlineGeometry.distanceToOutline(b, [c, d]),
          outlineGeometry.distanceToOutline(c, [a, b]), outlineGeometry.distanceToOutline(d, [a, b]));
        if (here < distance) {
          distance = here;
          closest = { leg, edge: edge + 1, boundary: ring ? "hole" : "outline", ...(ring ? { hole: ring } : {}) };
        }
      }
    }
    const state = distance === 0 ? "contacts_or_exits_boundary" : distance < minimum.value ? "below_edge_margin" : "meets_edge_margin";
    return { ...base, state, minimumObservedMargin: mm(distance), closest };
  });
  return { schema: "material-flow-alternatives/1", purpose: "directed_plan_geometry_only", snapshot: native.snapshot,
    direction: input.direction, corridorZoneId: input.corridorZoneId, assumption: input.assumption,
    minimumEdgeMargin: minimum, alternatives };
}
