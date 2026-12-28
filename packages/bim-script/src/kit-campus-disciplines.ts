import { isPlaced, zoneSpaceIds, type BimElement, type Level, type Vec2 } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { readCampusFootprints, type CampusFootprintReview } from "./kit-campus";

type Selection = CampusFootprintReview["sources"][number] & {
  readonly levelIds: readonly string[];
  readonly spaceIds: readonly string[];
  readonly structureIds: readonly string[];
  readonly equipmentIds: readonly string[];
  readonly zoneIds: readonly string[];
  readonly systems: readonly { readonly systemId: string; readonly memberIds: readonly string[] }[];
};
export interface CampusDisciplineHandoff {
  readonly datumLevelId: string;
  readonly buildings: readonly Selection[];
  readonly expected?: { readonly modelId: string; readonly revision: number };
}
type State = "in_scope" | "unread" | "unsupported" | "other_level" | "outside_footprint" | "other_system" | "dependency_not_checked";
export interface CampusMemberCheck { readonly id: string; readonly state: State; readonly levelId?: string }
export interface CampusZoneCheck extends CampusMemberCheck { readonly spaceIds?: readonly string[]; readonly servingEquipmentId?: string }
const refusal = (reason: string) => ({ state: "not_checked" as const, reason });
const pass = (row: CampusMemberCheck) => row.state === "in_scope";
const unique = (ids: readonly string[]) => ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 160) && new Set(ids).size === ids.length;
const idLists = (b: Selection) => [b.spaceIds, b.structureIds, b.equipmentIds, b.zoneIds, b.systems.map(({ systemId }) => systemId), ...b.systems.map(({ memberIds }) => memberIds)];

function pointsOf(record: BimElement, category: "space" | "part" | "structure" | "route"): readonly Vec2[] | undefined {
  if (category === "space") return record.kind === "space" && record.bounds.kind === "outline" ? record.bounds.outline : undefined;
  if (category === "part") return record.kind === "part" && isPlaced(record) ? [record.position] : undefined;
  if (category === "route") {
    if (record.kind === "run_segment") return record.flex ? undefined : [record.start, record.end];
    if (record.kind === "run_fitting") return record.ports.length > 0 ? [record.position, ...record.ports.map(({ position }) => position)] : undefined;
    return;
  }
  if (record.kind !== "column" && record.kind !== "beam" && record.kind !== "wall") return;
  const p = record.placement;
  return p?.kind === "point" ? [p.position] : p?.kind === "line" ? [p.start, p.end] : undefined;
}

/** A bounded native handoff, not a zone solver or a claim that unlisted systems are absent. */
export function readCampusDisciplineHandoff(ctx: ScriptContext, input: CampusDisciplineHandoff) {
  const buildingRows = input.buildings;
  if (buildingRows.length < 2 || buildingRows.length > 6 || buildingRows.some((b) => !b.levelIds.length || b.levelIds.length > 8 || !unique(b.levelIds) || b.systems.length > 8 ||
    idLists(b).some((ids) => ids.length > 32)) || !unique(buildingRows.flatMap((b) => [b.slabId, ...idLists(b).flat()]))) {
    return refusal("Supply distinct reviewed records and bounded selections for each building. Shared levels may be named by both buildings.");
  }
  const footprint = readCampusFootprints(ctx, { datumLevelId: input.datumLevelId, sources: buildingRows });
  if (footprint.state !== "reviewed") return refusal(footprint.reason);
  const { source } = footprint;
  if (input.expected && (input.expected.modelId !== source.modelId || input.expected.revision !== source.revision)) return refusal("The saved campus changed. Review discipline scope again.");
  const buildings = [];
  for (const scope of footprint.footprints) {
    const b = buildingRows.find((r) => r.buildingId === scope.buildingId);
    if (!b) return refusal(`List the building ${scope.buildingId} with its levels and systems.`);
    const levels = new Map<string, Level>();
    for (const id of b.levelIds) {
      const level = ctx.model.find(id);
      if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) return refusal("Each building needs exact readable native level IDs.");
      levels.set(id, level);
    }
    if (!levels.has(scope.nativeLevelId)) return refusal("Include the selected footprint's native level in each building scope.");
    const min = { x: measureIn(scope.bounds.min.x, "mm"), y: measureIn(scope.bounds.min.y, "mm") };
    const max = { x: measureIn(scope.bounds.max.x, "mm"), y: measureIn(scope.bounds.max.y, "mm") };
    // A nanometre fraction covers only the mm-to-SI conversion round-off at a footprint boundary.
    const epsilon = 1e-8;
    const within = ({ x, y }: Vec2) => Number.isFinite(x) && Number.isFinite(y) &&
      x >= min.x - epsilon && x <= max.x + epsilon && y >= min.y - epsilon && y <= max.y + epsilon;
    function check(id: string, category: "space" | "part" | "structure" | "route", systemId?: string): CampusMemberCheck {
      const e = ctx.model.find(id);
      if (!e || e.id !== id) return { id, state: "unread" };
      if (systemId !== undefined && ((e.kind !== "run_segment" && e.kind !== "run_fitting") || e.systemId !== systemId)) return { id, state: "other_system" };
      const points = pointsOf(e, category);
      if (!points?.length || !points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) return { id, state: "unsupported" };
      const placement = "placement" in e ? e.placement : undefined;
      const placedLevel = placement && "levelId" in placement && typeof placement.levelId === "string" ? placement.levelId : undefined;
      const levelId = "levelId" in e && typeof e.levelId === "string" ? e.levelId : placedLevel;
      if (!levelId || !levels.has(levelId)) return { id, state: "other_level", ...(levelId ? { levelId } : {}) };
      return { id, state: points.every(within) ? "in_scope" : "outside_footprint", levelId };
    }
    const spaces = [...b.spaceIds].sort().map((id) => check(id, "space"));
    const structure = [...b.structureIds].sort().map((id) => check(id, "structure"));
    const equipment = [...b.equipmentIds].sort().map((id) => check(id, "part"));
    const zoneSpaces = new Set(spaces.filter(pass).map(({ id }) => id));
    const zoneEquipment = new Set(equipment.filter(pass).map(({ id }) => id));
    let hasThermalZone = false;
    const zones: CampusZoneCheck[] = [...b.zoneIds].sort().map((id) => {
      const z = ctx.model.find(id);
      if (!z) return { id, state: "unread" };
      if (z.kind !== "zone" || (z.bounds && z.bounds.kind !== "spaces")) return { id, state: "unsupported" };
      const members = zoneSpaceIds(z);
      if (!members.length || !members.every((member) => zoneSpaces.has(member)) || !z.servedBy || !zoneEquipment.has(z.servedBy)) {
        return { id, state: "dependency_not_checked" };
      }
      if (z.purpose === "thermal") hasThermalZone = true;
      return { id, state: "in_scope", spaceIds: [...members].sort(), servingEquipmentId: z.servedBy };
    });
    const systems = [...b.systems].sort((a, b) => a.systemId < b.systemId ? -1 : 1).map(({ systemId, memberIds }) => {
      const system = ctx.model.find(systemId);
      if (system?.kind !== "mep_system") return { systemId, state: system ? "unsupported" as const : "unread" as const, members: [] };
      const members = [...memberIds].sort().map((id) => check(id, "route", systemId));
      return { systemId, state: members.length && members.every(pass) ? "in_scope" as const : "partial" as const,
        domain: system.domain, systemKind: system.systemKind, use: system.domain === "profile" ? "coordination_only" as const : "native_route_only" as const, members };
    });
    buildings.push({ buildingId: scope.buildingId, buildingType: scope.buildingType, footprintId: scope.slabId,
      levels: [...levels.values()].sort((a, b) => a.id < b.id ? -1 : 1).map(({ id }) => ({ id, storeyKey: `${scope.buildingId}:${id}` })),
      spaces, structure, equipment, zones, systems, thermalBasis: hasThermalZone ? "named_zone_relationships" as const : "not_established" as const });
  }
  return { state: "reviewed" as const, source, scope: "selected_native_plan_anchors" as const, buildings };
}

export type CampusDisciplineHandoffResult = ReturnType<typeof readCampusDisciplineHandoff>;
