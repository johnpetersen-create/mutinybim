/** Lavatories with vents that end 9 ft up, and roofs over them: shared by the tests of roofs modeled here and linked. */
import type { Command } from "@permitzip/bim-kernel";
import { FT, IN, PVC, SAN, VENT, VentBuilding, aavType, fixtureType } from "./issue-1128-fixtures";

const LAV = fixtureType("Lavatory", { dfu: 1, wasteIn: 1.25, vent: true, ventZMm: 0, rimMm: 150 });
const trunkZ = (x: number): number => -12 * IN - (x / FT) * 0.25 * IN;
/** The roof slab is 200 mm thick; its top is its base offset plus that. */
export const ROOF_THICKNESS = 200;

export function trunk(b: VentBuilding): void {
  b.ok({ type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -12 * IN, slopeInPerFt: 0.25, system: SAN, points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }] });
}

/** A lavatory 2 ft off the trunk at `x`, dry-vented up 4 ft over to an outlet of the given kind, 9 ft up unless `topFt` says otherwise. */
export function lavWithVent(b: VentBuilding, id: string, x: number, end: "vtr" | "closed-cap" | "open" | "capped", topFt = 9): void {
  b.place(id, "pt-lav", LAV, { x, y: -2 * FT }, 2.5 * FT);
  b.ok({ type: "route_run", idPrefix: `${id}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: trunkZ(x) + 0.5 * IN, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, to: { kind: "run_branch", segmentId: "trunk-s1" }, points: [{ x, y: -2 * FT }, { x, y: 0 }] } as Command);
  const at = { x, y: -6 * FT };
  const attached = end === "vtr" || end === "closed-cap";
  const outlet = `${id}-out`;
  if (attached) {
    b.place(outlet, `pt-${outlet}`, { ...aavType(), familyName: end === "vtr" ? "Vent through roof" : "Closed test cap", typeValues: end === "vtr" ? { default_connection_type: "VTR" } : {} }, at, topFt * FT);
  }
  const points = [{ x, y: -2 * FT, elevationMm: 7 * FT }, { ...at, elevationMm: 7 * FT }];
  if (!attached) points.push({ ...at, elevationMm: topFt * FT });
  b.ok({
    type: "route_run", idPrefix: `${id}-v`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT, from: { kind: "part", partId: id, connectorId: "v" }, points,
    ...(attached ? { to: { kind: "part" as const, partId: outlet, connectorId: "vent_in" } } : { capEnd: end === "capped" }),
  } as Command);
}

/** A roof over the plan rectangle, its base `baseMm` above the level; `values` can make it a sloped shed roof. */
export function roof(b: VentBuilding, id: string, x0: number, x1: number, baseMm: number, values: Record<string, number | string> = {}): void {
  b.ok({
    type: "create_element", elementId: id, kind: "architecture.roof", levelId: "lvl-1",
    placement: { kind: "area", outline: [{ x: x0, y: -9 * FT }, { x: x1, y: -9 * FT }, { x: x1, y: -3 * FT }, { x: x0, y: -3 * FT }] },
    size: { thicknessMm: ROOF_THICKNESS }, values: { "architecture.base_offset_mm": baseMm, ...values },
  } as Command);
}
