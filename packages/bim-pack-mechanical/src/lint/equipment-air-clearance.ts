// SPDX-License-Identifier: Apache-2.0
import { isRefrigerantLine } from "../services/rows";
import { clearanceBounds, intakeOf, isNonStandingHosting, mountBox, mountedConnectors, partBaseMm, partClearances, partHosting, resolveConnectors, resolveGeometry, type BimElement, type ClearanceFace, type ModelState, type PartInstance, type PartTypeDefinition, type PartTypeElement, type PlacedClearance, type ResolvedConnector } from "@permitzip/bim-kernel";
import { clip, elementTypeReadIssue, feet, mountingOf, type RuleDef } from "@permitzip/bim-lint";
import { isHydronicSystemKind } from "../connections/couplings";

/**
 * Equipment that takes in outdoor air or rejects heat to the air around it
 * needs open space at those faces. `clearance-intrusion` measures only the
 * zones a part declares, so a unit with one service zone passes with its hood
 * against a screen. This rule asks whether the zones are declared at all.
 *
 *   equipment-air-clearance-missing  no clearance at an open outdoor air intake, or for condenser air in and out
 *
 * It reads what the type says, never its name:
 *   intake     an `outside_air` duct opening, open to the air (a hood, louver or
 *              screen, or open as designed) and not joined to a duct. A hood that
 *              opens downward is on the side of the unit nearest it.
 *   condenser  a `condenser` section not cooled by water, refrigerant returning
 *              in the larger line of a unit without ducts, or a DX coil beside an
 *              open intake with no pipe that could carry the heat elsewhere.
 * Condenser air needs a way in and a way out: two `mechanical.airflow` faces, or
 * three faces of any purpose (one is the service panel), beside the intake's own.
 * Hung equipment and types that don't say enough are counted as not checked.
 * Depths come from the manufacturer, so the rule never judges one.
 */

export const EQUIPMENT_AIR_CLEARANCE_RULE_ID = "equipment-air-clearance-missing";

const AIRFLOW = "mechanical.airflow";
/** Pipes that never take a condenser's heat away. Any other pipe leaves it undecided. */
const NO_HEAT_PIPES: ReadonlySet<string> = new Set(["natural_gas", "condensate", "domestic_cold_water"]);
const COOLING_RATINGS = ["cooling_tons", "cooling_capacity_btuh"] as const;

type Answer = "yes" | "no" | "unknown";

/** Whether outdoor air enters at this opening from the air around the unit. */
function opensOutdoors(part: PartInstance, c: ResolvedConnector): Answer {
  if (c.domain !== "duct" || c.systemKind !== "outside_air" || c.flowDirection === "out" || part.links?.[c.id]) return "no";
  const placed = part.connectorDispositions?.[c.id]?.status;
  if (placed === "capped") return "no";
  if (placed === "future") return "unknown";
  const open = placed === "open_as_designed" || c.openAsDesigned === true || c.endType === "mechanical.atmosphere" || intakeOf(c, part.intakes) !== null;
  return open ? "yes" : "unknown";
}

/** Whether the unit rejects its cooling heat to the air around it. */
function rejectsHeat(def: PartTypeDefinition, connectors: readonly ResolvedConnector[], openIntake: boolean): Answer {
  const pipes = connectors.filter((c) => c.domain === "pipe");
  const ducts = connectors.filter((c) => c.domain === "duct");
  const lines = pipes.filter((c) => isRefrigerantLine(c.systemKind));
  const condenser = def.sections?.find((s) => s.role === "condenser");
  if (condenser) {
    if (condenser.params?.medium === "air") return "yes";
    // Chilled water leaves the evaporator. Any other loop may cool the condenser.
    return pipes.every((c) => NO_HEAT_PIPES.has(c.systemKind) || isRefrigerantLine(c.systemKind) || c.systemKind.startsWith("chilled_water_")) ? "yes" : "unknown";
  }
  if (lines.length > 0) {
    if (ducts.length > 0) return "no";
    const bore = (way: "in" | "out") => Math.max(0, ...lines.filter((c) => c.flowDirection === way).map((c) => c.diameter ?? 0));
    const [back, away] = [bore("in"), bore("out")];
    if (back === 0 || away === 0 || back === away) return "unknown";
    return back > away ? "yes" : "no";
  }
  const dx = def.sections?.some((s) => s.role === "cooling_coil" && s.params?.medium === "dx") ?? false;
  if (dx) return openIntake && pipes.every((c) => NO_HEAT_PIPES.has(c.systemKind)) ? "yes" : "unknown";
  if (COOLING_RATINGS.some((name) => Number(def.typeValues[name]) > 0)) return ducts.length > 0 && pipes.some((c) => isHydronicSystemKind(c.systemKind)) ? "no" : "unknown";
  return ducts.length === 0 && pipes.length === 0 && !def.sections?.length ? "unknown" : "no";
}

/** The side an opening is on: the way it faces, or for one facing down the side of the unit nearest it. */
function faceOf(c: ResolvedConnector, box: ReturnType<typeof clearanceBounds>): ClearanceFace {
  const [x, y, z] = c.direction;
  if (z > Math.max(Math.abs(x), Math.abs(y))) return "top";
  if (Math.max(Math.abs(x), Math.abs(y)) > Math.abs(z)) return Math.abs(x) >= Math.abs(y) ? (x > 0 ? "front" : "back") : y > 0 ? "left" : "right";
  const [px, py] = c.position;
  const sides: [ClearanceFace, number][] = [["front", box.max[0] - px], ["back", px - box.min[0]], ["left", box.max[1] - py], ["right", py - box.min[1]]];
  return sides.reduce((best, side) => (side[1] < best[1] ? side : best))[0];
}

/** Whether a zone lies in front of the middle of an opening on its face. `baseMm` is the unit's base elevation, as a zone's height can start at the floor below it. */
function covers(zone: PlacedClearance, face: ClearanceFace, c: ResolvedConnector, baseMm: number): boolean {
  if (zone.face !== face) return false;
  const height = baseMm + c.position[2];
  if (face !== "top" && (height < zone.bottomMm || height > zone.topMm)) return false;
  const along = face === "front" || face === "back" ? [1] as const : face === "left" || face === "right" ? [0] as const : [0, 1] as const;
  return along.every((axis) => zone.min[axis] <= c.position[axis] && c.position[axis] <= zone.max[axis]);
}

interface AirNeeds {
  readonly part: PartInstance;
  readonly type: PartTypeElement;
  readonly intakes: readonly { readonly connector: ResolvedConnector; readonly face: ClearanceFace }[];
  readonly rejects: boolean;
  /** Something about its air or heat the model doesn't say. */
  readonly undecided: boolean;
  readonly hung: boolean;
}

function airNeeds(model: ModelState, el: BimElement): AirNeeds | null {
  if (el.kind !== "part" || el.planned !== undefined) return null;
  const type = model.elements[el.typeId];
  if (type?.kind !== "part_type" || type.definition.category !== "mechanical_equipment") return null;
  const def = type.definition;
  // As the unit stands: its zones turn with its mount, so its openings and its box must too.
  const connectors = mountedConnectors(resolveConnectors(def, el.values), el.mount);
  const openings = connectors.map((connector) => ({ connector, open: opensOutdoors(el, connector) }));
  const open = openings.filter((o) => o.open === "yes");
  const rejects = rejectsHeat(def, connectors, open.length > 0);
  const box = mountBox(el.mount, clearanceBounds(resolveGeometry(def, el.values)));
  const wall = el.host?.kind === "wall_face" || el.host?.kind === "linked_wall_face";
  const mode = partHosting(type.id, def, el.mount)?.mode;
  return {
    part: el,
    type,
    intakes: open.map(({ connector }) => ({ connector, face: faceOf(connector, box) })),
    rejects: rejects === "yes",
    undecided: rejects === "unknown" || openings.some((o) => o.open === "unknown"),
    hung: wall || isNonStandingHosting(mode) || mountingOf(el, type) === "hung",
  };
}

export const equipmentAirClearanceRule: RuleDef = {
  id: EQUIPMENT_AIR_CLEARANCE_RULE_ID,
  version: 3,
  pack: "clearance",
  severity: "warning",
  title: "Standing equipment that takes in outdoor air or rejects heat, with no clearance declared where that air enters or leaves",
  scope: "element",
  kinds: ["part"],
  partialReadIssue: elementTypeReadIssue(EQUIPMENT_AIR_CLEARANCE_RULE_ID, "part"),
  notChecked: {
    skips: (model, el) => {
      const needs = airNeeds(model, el);
      return needs !== null && (needs.undecided || (needs.hung && (needs.rejects || needs.intakes.length > 0)));
    },
    words: (n) => `not checked for air clearance: ${n} piece${n === 1 ? "" : "s"} of equipment, because ${n === 1 ? "it is" : "they are"} hung or the type doesn't say how it takes in outdoor air or rejects heat. Mark an outdoor air opening openAsDesigned or give it an intake, size refrigerant lines and their flow direction, or add a condenser section. Check hung equipment by eye.`,
  },
  run: (ctx, el) => {
    const needs = airNeeds(ctx.model, el);
    if (!needs || needs.hung || (!needs.rejects && needs.intakes.length === 0)) return;
    // A foreign-systems zone lets a wall stand in it, and a moving panel's envelope isn't there for air.
    const zones = partClearances(ctx.model, needs.part).filter((z) => z.excludes !== "foreign_systems" && z.face !== "bottom" && !("position" in z));
    const baseMm = partBaseMm(ctx.model, needs.part);
    const blocked = needs.intakes.filter(({ connector, face }) => !zones.some((z) => covers(z, face, connector, baseMm))).map((i) => i.face);
    const others = zones.filter((z) => !needs.intakes.some((i) => i.face === z.face));
    const faces = (of: readonly PlacedClearance[]) => new Set(of.map((z) => z.face)).size;
    const condenser = needs.rejects && faces(others.filter((z) => z.purpose === AIRFLOW)) < 2 && faces(others) < 3;
    if (blocked.length === 0 && !condenser) return;
    const sides = [...new Set(blocked)].join(", ");
    const where = [...(sides ? [`at its outdoor air intake (${sides})`] : []), ...(condenser ? ["where its condenser air enters and leaves"] : [])].join(" or ");
    const body = ctx.body(el.id);
    const at = needs.part.position;
    ctx.emit({
      rule: EQUIPMENT_AIR_CLEARANCE_RULE_ID,
      severity: "warning",
      elementIds: [el.id],
      at: { level: ctx.levelNameOf(el), x_ft: feet(at.x), y_ft: feet(at.y), z_ft: feet(body?.box.min.z ?? 0) },
      message: clip(`${ctx.name(el.id)} declares no clearance ${where}, so that space isn't checked`),
      fix: { tool: "bim_run_script", hint: `add ${AIRFLOW} clearances to its type there (PartBuilder.clearance), with the manufacturer's depths` },
    });
  },
};
