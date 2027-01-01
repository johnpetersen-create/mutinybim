// SPDX-License-Identifier: Apache-2.0
import { ratingOf } from "@permitzip/bim-kernel/rated-routes";
import {
  clipSegmentToPolygon,
  elementsOfKind,
  polygonOverlapAreaMm2,
  lengthText,
  levelOf,
  pointInPolygon,
  recordsOfKinds,
  unitSystemOf,
  type BimElement,
  type Opening,
  type Room,
  type Slab,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { asRailing, asRoof, asStair, railingSpec } from "@permitzip/bim-pack-architecture";
import {
  levelKeyOf,
  liveOpeningWorldPoint,
  readBooleanValue,
  readNumberValue,
  readStringValue,
  ringCenter,
  retained,
  stands,
  wallUnitAxes,
  wallLengthMm,
  wallGrossAreaMm2,
  wallFaceAreaMm2,
  openingSpanOf,
  type Elements,
} from "../geometry";
import { ARCH_RAILING_KIND, ARCH_ROOF_KIND, ARCH_SHARED_PARAM, ARCH_STAIR_KIND, RESIDENTIAL_PACK_ID, RESIDENTIAL_PARAM } from "../ids";
import { resolveResidentialThresholds } from "../provisions/thresholds";
import { type ScreeningRule, emitFinding, IN_MM, isSleepingRoom } from "../shared";
import { stairMetrics } from "../stairs";
import {
  ENERGY_REMODEL_LINT,
  ENERGY_REMODEL_PARAM,
  GARAGE_DOOR_MATERIALS,
  readOccupancyScope,
  readRawNum,
} from "./parameters";

/** A point this close to an outline is on it, mm. */
const OUTLINE_TOL_MM = 5;

/** IRC R302.6 screening gypsum thicknesses (mm). */
const GARAGE_WALL_GYPSUM_MM = 12.7; // 1/2 in.
const GARAGE_HABITABLE_ABOVE_GYPSUM_MM = 15.875; // 5/8 in. Type X
const GARAGE_DOOR_MIN_MINUTES = 20;

/** IRC R302.1 screening distances (mm). */
const FIRE_SEP_TWO_FT_MM = 609.6;

/** IRC R311.7 & R312.1 screening dimensions (mm). */
const IRC_MAX_RISER_MM = 196.85; // 7.75 in.
const IRC_MIN_TREAD_MM = 254; // 10 in.
const IRC_MIN_STAIR_WIDTH_MM = 914.4; // 36 in.
const IRC_MIN_HEADROOM_MM = 2032; // 80 in.

/** What still stands once demolition is done. */
interface IrcExtraIndex {
  readonly roomsByLevel: ReadonlyMap<string, readonly Room[]>;
  readonly openingsByHost: ReadonlyMap<string, readonly Opening[]>;
  readonly slabs: readonly Slab[];
  readonly roofs: readonly BimElement[];
}

const indexCache = new WeakMap<Elements, IrcExtraIndex>();

function ircIndexOf(elements: Elements): IrcExtraIndex {
  const cached = indexCache.get(elements);
  if (cached) return cached;

  const roomsByLevel = new Map<string, Room[]>();
  for (const room of elementsOfKind(elements, "room").filter(retained)) {
    const key = levelKeyOf(elements, room);
    const list = roomsByLevel.get(key);
    if (list) list.push(room);
    else roomsByLevel.set(key, [room]);
  }

  const openingsByHost = new Map<string, Opening[]>();
  for (const op of elementsOfKind(elements, "opening").filter((o) => stands(elements, o))) {
    const list = openingsByHost.get(op.hostId);
    if (list) list.push(op);
    else openingsByHost.set(op.hostId, [op]);
  }

  const slabs = elementsOfKind(elements, "slab").filter(retained);
  const roofs = recordsOfKinds(elements, [ARCH_ROOF_KIND]).filter(retained);

  const built: IrcExtraIndex = { roomsByLevel, openingsByHost, slabs, roofs };
  indexCache.set(elements, built);
  return built;
}

function effectiveRoomScope(elements: Elements, room: Room): "irc_dwelling" | "accessory_garage" | "commercial" | undefined {
  const explicit = readOccupancyScope(elements, room);
  if (explicit) return explicit;
  if (isSleepingRoom(elements, room)) return "irc_dwelling";
  return undefined;
}

interface Separation {
  readonly start: number;
  readonly end: number;
  readonly garage: Room;
  readonly dwelling: Room;
}

/** Clip both wall faces to room outlines. Only overlapping lengths on opposite
 * sides separate two rooms. A short shared section can fall between sample points. */
function garageSeparations(elements: Elements, wall: Wall, rooms: readonly Room[]): Separation[] {
  const { tangent, normal } = wallUnitAxes(wall);
  const station = (p: Vec2) => (p.x - wall.start.x) * tangent.x + (p.y - wall.start.y) * tangent.y;
  const garages = rooms.filter((room) => effectiveRoomScope(elements, room) === "accessory_garage");
  if (!garages.length) return [];
  const dwellings = rooms.filter((room) => effectiveRoomScope(elements, room) === "irc_dwelling");
  const spans = (group: readonly Room[], offset: number) => {
    const point = (p: Vec2) => ({ x: p.x + normal.x * offset, y: p.y + normal.y * offset });
    const a = point(wall.start);
    const b = point(wall.end);
    return group.flatMap((room) => clipSegmentToPolygon(a, b, room.outline)
      .map(([from, to]) => ({ room, start: station(from), end: station(to) })));
  };
  const pairs: Separation[] = [];
  const distance = wall.thickness / 2 + OUTLINE_TOL_MM;
  for (const side of [-distance, distance]) {
    const inside = spans(garages, side);
    if (!inside.length) continue;
    const outside = spans(dwellings, -side);
    for (const g of inside) {
      for (const d of outside) {
        const start = Math.max(g.start, d.start);
        const end = Math.min(g.end, d.end);
        if (end - start > 1) pairs.push({ start, end, garage: g.room, dwelling: d.room });
      }
    }
  }
  return pairs;
}

function hasHabitableRoomAbove(elements: Elements, idx: IrcExtraIndex, garage: Room): boolean {
  const garageLevel = levelOf(elements, garage);
  const garageElev = garageLevel ? garageLevel.elevationMm : 0;
  for (const [lvlKey, rooms] of idx.roomsByLevel) {
    const lvlEl = elements[lvlKey];
    const elev = lvlEl?.kind === "level" ? lvlEl.elevationMm : garageElev;
    if (elev <= garageElev + 100) continue;
    for (const room of rooms) {
      const habitable = readBooleanValue(elements, room, RESIDENTIAL_PARAM.isHabitable);
      if ((habitable ?? effectiveRoomScope(elements, room) === "irc_dwelling") && polygonOverlapAreaMm2(garage.outline, room.outline) > 0) {
        return true;
      }
    }
  }
  return false;
}

/**
 * IRC R302.5.1 & R302.6 screening: checks walls shared between an
 * `accessory_garage` room and an `irc_dwelling` room.
 */
export const GARAGE_DWELLING_SEPARATION_RULE: ScreeningRule = {
  id: ENERGY_REMODEL_LINT.garageDwellingSeparation,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Garage-to-dwelling separation, gypsum thickness, or door rating defect (IRC R302.5.1 / R302.6)",
  scope: "element",
  kinds: ["wall", "room"],
  reads: ["wall", "room", "opening", "level", "element_type"],
  run(ctx, el, screened) {
    const elements = ctx.model.elements;
    if (!stands(elements, el)) return;
    const idx = ircIndexOf(elements);
    // Table R302.6 assigns the thicker Type X protection to the horizontal
    // separation, even in a garage with no shared vertical dwelling wall.
    if (el.kind === "room") {
      if (effectiveRoomScope(elements, el) !== "accessory_garage" || !hasHabitableRoomAbove(elements, idx, el)) return;
      screened?.();
      const thickness = readNumberValue(elements, el, ENERGY_REMODEL_PARAM.garageSeparationGypsumMm);
      const typeX = readBooleanValue(elements, el, ENERGY_REMODEL_PARAM.garageCeilingTypeX);
      if (!typeX || thickness === undefined || thickness < GARAGE_HABITABLE_ABOVE_GYPSUM_MM - 1e-6) {
        emitFinding(ctx, el, {
          rule: ENERGY_REMODEL_LINT.garageDwellingSeparation,
          subject: "garage-ceiling",
          severity: "warning",
          elementIds: [el.id],
          at: ringCenter(el.outline),
          message: "Check garage ceiling separation below habitable rooms for at least 5/8 in. Type X gypsum or equivalent (IRC Table R302.6). State the assembly on the garage room.",
        });
      }
      return;
    }
    if (el.kind !== "wall") return;
    const rooms = idx.roomsByLevel.get(levelKeyOf(elements, el)) ?? [];
    if (rooms.length < 2) return;

    const { lengthMm } = wallUnitAxes(el);
    if (lengthMm <= 1) return;

    const pairs = garageSeparations(elements, el, rooms);
    const first = pairs[0];
    if (!first) return;
    screened?.();

    const units = unitSystemOf(ctx.model);
    const mid = liveOpeningWorldPoint(el, { offset: (first.start + first.end) / 2 });
    const reqGypsumMm = GARAGE_WALL_GYPSUM_MM;
    const gypsumMm = readNumberValue(elements, el, ENERGY_REMODEL_PARAM.garageSeparationGypsumMm);

    if (gypsumMm === undefined || gypsumMm < reqGypsumMm - 1e-6) {
      const spec = "1/2 in. gypsum or equivalent";
      emitFinding(ctx, el, {
        rule: ENERGY_REMODEL_LINT.garageDwellingSeparation,
        severity: "error",
        elementIds: [el.id, ...new Set(pairs.flatMap(({ garage, dwelling }) => [garage.id, dwelling.id]))],
        at: mid,
        message: `Garage-to-dwelling wall ${el.id} requires at least ${lengthText(reqGypsumMm, units)} ${spec} on the garage side (IRC R302.6); current value is ${gypsumMm !== undefined ? lengthText(gypsumMm, units) : "unstated"}.`,
      });
    }

    const hosted = idx.openingsByHost.get(el.id) ?? [];
    for (const op of hosted) {
      if (op.openingType !== "door") continue;
      const pt = liveOpeningWorldPoint(el, op);
      const serving = pairs.filter(({ start, end }) => op.offset >= start && op.offset <= end);
      if (!serving.length) continue;
      const label = op.mark ? `door ${op.mark}` : `door ${op.id}`;
      const sleeping = serving.find(({ dwelling }) => isSleepingRoom(elements, dwelling))?.dwelling;
      if (sleeping) {
        emitFinding(ctx, op, {
          rule: ENERGY_REMODEL_LINT.garageDwellingSeparation,
          severity: "error",
          elementIds: [op.id, el.id, sleeping.id],
          at: pt,
          message: `Direct ${label} between garage and sleeping room ${sleeping.name || sleeping.id} is prohibited (IRC R302.5.1). Relocate the door to a non-sleeping space such as a hallway or mudroom.`,
        });
        continue;
      }

      const selfClosing = readBooleanValue(elements, op, ENERGY_REMODEL_PARAM.doorSelfClosing);
      const doorIssues: string[] = [];
      const hours = ratingOf(elements, op, "fire_resistance");
      const effectiveMin = hours === null ? undefined : hours * 60;
      const material = readStringValue(elements, op, ENERGY_REMODEL_PARAM.garageDoorMaterial);
      const thickness = readNumberValue(elements, op, ENERGY_REMODEL_PARAM.garageDoorThicknessMm);
      const prescriptive = GARAGE_DOOR_MATERIALS.some((value) => value === material) &&
        thickness !== undefined && thickness >= 1.375 * 25.4 - 1e-6;
      if (!prescriptive && (effectiveMin === undefined || effectiveMin < GARAGE_DOOR_MIN_MINUTES - 1e-4)) {
        doorIssues.push("verify a 20-minute rating or at least 1-3/8 in. solid wood, solid steel or honeycomb-core steel");
      }
      if (!selfClosing) doorIssues.push("verify a self-closing or automatic-closing device");
      if (!readBooleanValue(elements, op, ENERGY_REMODEL_PARAM.doorSelfLatching)) doorIssues.push("verify self-latching");
      if (doorIssues.length > 0) {
        emitFinding(ctx, op, {
          rule: ENERGY_REMODEL_LINT.garageDwellingSeparation,
          severity: "error",
          elementIds: [op.id, el.id],
          at: pt,
          message: `Garage-to-dwelling ${label} needs IRC R302.5.1 review: ${doorIssues.join("; ")}.`,
        });
      }
    }
  },
};

/**
 * IRC R302.1 screening: exterior residential walls closer than 5 ft (1524 mm)
 * to a property line require 1-hr fire resistance, limited eave projections,
 * and no openings when closer than 3 ft (914.4 mm).
 */
export const PROPERTY_LINE_SEPARATION_RULE: ScreeningRule = {
  id: ENERGY_REMODEL_LINT.propertyLineSeparation,
  version: 2,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Exterior wall close to property line fails fire-separation screening (IRC R302.1)",
  scope: "element",
  kinds: ["wall"],
  reads: ["wall", "opening", "level", "element_type", "determination"],
  run(ctx, el, screened) {
    if (el.kind !== "wall") return;
    const elements = ctx.model.elements;
    if (!stands(elements, el)) return;
    if (readOccupancyScope(elements, el) === "commercial") return;
    if (readBooleanValue(elements, el, ARCH_SHARED_PARAM.isExternal) === false) return;

    const distMm = readNumberValue(elements, el, ENERGY_REMODEL_PARAM.fireSeparationDistanceMm);
    if (distMm === undefined) return screened?.("unchecked");
    screened?.();
    const sprinklered = readBooleanValue(elements, el, ENERGY_REMODEL_PARAM.sprinkleredDwelling) === true;
    const limits = resolveResidentialThresholds(ctx.model).separation;
    const unrestrictedMm = (sprinklered ? limits.sprinkleredIn : limits.wallIn) * IN_MM;
    const noOpeningMm = limits.openingIn * IN_MM;
    const projectionMm = readNumberValue(elements, el, ENERGY_REMODEL_PARAM.eaveProjectionMm) ?? 0;
    if (distMm >= Math.max(unrestrictedMm, noOpeningMm) - 1e-6 && distMm - projectionMm >= FIRE_SEP_TWO_FT_MM - 1e-6) return;

    const units = unitSystemOf(ctx.model);
    const mid = { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2 };
    const issues: string[] = [];
    const affectedIds: string[] = [el.id];

    const ratingHr = ratingOf(elements, el, "fire_resistance") ?? undefined;
    if (distMm < unrestrictedMm - 1e-6 && (ratingHr === undefined || ratingHr < 1 - 1e-4)) {
      issues.push(
        `requires at least a 1-hr fire-resistance rating (< ${lengthText(unrestrictedMm, units)}; stated: ${ratingHr !== undefined ? `${ratingHr} hr` : "unstated"})`,
      );
    }

    if (projectionMm > 0) {
      if (distMm - projectionMm < FIRE_SEP_TWO_FT_MM - 1e-6) {
        issues.push(
          `eave projection (${lengthText(projectionMm, units)}) extends closer than ${lengthText(FIRE_SEP_TWO_FT_MM, units)} to the property line`,
        );
      }
    }

    const openings = ircIndexOf(elements).openingsByHost.get(el.id) ?? [];
    if (distMm < noOpeningMm - 1e-6) {
      if (openings.length > 0) {
        const names = openings.map((o) => o.mark || o.id).join(", ");
        for (const op of openings) affectedIds.push(op.id);
        issues.push(`openings are prohibited at < ${lengthText(noOpeningMm, units)}: ${names}`);
      }
    } else if (!sprinklered && distMm < unrestrictedMm - 1e-6 && openings.length) {
      // An opening is its actual cut. Clip to the sloping profile and count overlaps once.
      const gross = wallGrossAreaMm2(el);
      const net = wallFaceAreaMm2(el, 0, wallLengthMm(el), openings.map((op) => openingSpanOf(elements, op)));
      const pct = gross > 0 ? 100 * (gross - net) / gross : NaN;
      if (!Number.isFinite(pct) || pct > limits.areaPct + 1e-8) {
        for (const op of openings) affectedIds.push(op.id);
        issues.push(Number.isFinite(pct) ? `openings cover ${pct.toFixed(2)}% of the wall, over the ${limits.areaPct}% maximum (Table R302.1(1))` : "opening percentage not checked: missing wall area");
      }
    }

    if (issues.length > 0) {
      emitFinding(ctx, el, {
        rule: ENERGY_REMODEL_LINT.propertyLineSeparation,
        severity: "error",
        elementIds: affectedIds,
        at: mid,
        message: `Exterior wall ${el.id} at ${lengthText(distMm, units)} fire separation fails IRC R302.1 screening: ${issues.join("; ")}.`,
      });
    }
  },
};

function segmentIntersectionParam(
  p0: { readonly x: number; readonly y: number },
  p1: { readonly x: number; readonly y: number },
  q0: { readonly x: number; readonly y: number },
  q1: { readonly x: number; readonly y: number },
): number | null {
  const rx = p1.x - p0.x;
  const ry = p1.y - p0.y;
  const sx = q1.x - q0.x;
  const sy = q1.y - q0.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) <= 1e-9) return null;
  const dx = q0.x - p0.x;
  const dy = q0.y - p0.y;
  const t = (dx * sy - dy * sx) / denom;
  const u = (dx * ry - dy * rx) / denom;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  return Math.min(1, Math.max(0, t));
}

function segmentPolygonParamRange(
  start: { readonly x: number; readonly y: number },
  end: { readonly x: number; readonly y: number },
  outline: readonly { readonly x: number; readonly y: number }[],
): { readonly t0: number; readonly t1: number } | null {
  const cuts = [0, 1];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (!a || !b) continue;
    const t = segmentIntersectionParam(start, end, a, b);
    if (t !== null) cuts.push(t);
  }
  cuts.sort((a, b) => a - b);
  let t0: number | null = null;
  let t1: number | null = null;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i] ?? 0;
    const b = cuts[i + 1] ?? 0;
    if (b - a <= 1e-4) continue;
    const mid = (a + b) / 2;
    const pt = { x: start.x + (end.x - start.x) * mid, y: start.y + (end.y - start.y) * mid };
    if (pointInPolygon(pt, outline, OUTLINE_TOL_MM)) {
      if (t0 === null) t0 = a;
      t1 = b;
    }
  }
  return t0 !== null && t1 !== null ? { t0, t1 } : null;
}

function findOverheadClearanceMm(
  elements: Elements,
  idx: IrcExtraIndex,
  start: { readonly x: number; readonly y: number },
  end: { readonly x: number; readonly y: number },
  baseElevMm: number,
  topElevMm: number,
): number | null {
  let minClearance: number | null = null;
  const checkSurface = (surface: BimElement, thicknessMm: number, baseOffsetMm: number, outline: readonly { readonly x: number; readonly y: number }[]) => {
    if (outline.length < 3) return;
    const lvl = levelOf(elements, surface);
    const surfElev = (lvl ? lvl.elevationMm : 0) + baseOffsetMm;
    const range = segmentPolygonParamRange(start, end, outline);
    if (!range) return;
    // Ignore the lower floor at the foot and an arrival landing slab meeting the top of the flight.
    if (surfElev <= baseElevMm + 100) return;
    if (range.t0 >= 0.96 && Math.abs(surfElev - topElevMm) <= 50) return;
    const undersideMm = surfElev - Math.max(0, thicknessMm);
    const stairLowUnder = baseElevMm + (topElevMm - baseElevMm) * range.t0;
    if (undersideMm <= stairLowUnder + 50) return;
    const stairHighUnder = baseElevMm + (topElevMm - baseElevMm) * range.t1;
    const clearanceMm = Math.max(0, undersideMm - stairHighUnder);
    if (minClearance === null || clearanceMm < minClearance) minClearance = clearanceMm;
  };

  for (const slab of idx.slabs) {
    const offset = slab.placement?.kind === "area" ? slab.placement.offsetMm : 0;
    checkSurface(slab, slab.thickness, offset, slab.outline);
  }
  for (const el of idx.roofs) {
    const roof = asRoof(el);
    if (roof) checkSurface(el, roof.thicknessMm, roof.baseOffsetMm, roof.outline);
  }
  return minClearance;
}

/**
 * IRC R311.7 & R312.1 screening: runs **strictly** when an element opts into
 * `residential.occupancy_scope === "irc_dwelling"` so it never collides with
 * `bim-pack-architecture`'s IBC commercial stair and guard checks.
 */
export const IRC_STAIR_AND_GUARD_RULE: ScreeningRule = {
  id: ENERGY_REMODEL_LINT.ircStairAndGuard,
  version: 2,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Residential IRC stair geometry or guard height defect (R311.7 / R312.1)",
  scope: "element",
  kinds: [ARCH_STAIR_KIND, ARCH_RAILING_KIND],
  reads: [ARCH_STAIR_KIND, ARCH_RAILING_KIND, "level", "slab", ARCH_ROOF_KIND, "element_type", "determination"],
  run(ctx, el, screened) {
    const elements = ctx.model.elements;
    if (!stands(elements, el)) return;
    if (readOccupancyScope(elements, el) !== "irc_dwelling") return;
    const units = unitSystemOf(ctx.model);

    const railing = asRailing(el);
    if (railing) {
      screened?.();
      const { heightMm } = railingSpec(railing, elements);
      const role = readStringValue(elements, el, ENERGY_REMODEL_PARAM.guardLocation);
      const limits = resolveResidentialThresholds(ctx.model).guard;
      const onFlight = role === "open_stair" || role === "open_stair_handrail";
      const min = (onFlight ? limits.stairIn : limits.levelIn) * IN_MM;
      const tooTall = role === "open_stair_handrail" && heightMm > limits.handrailMaxIn * IN_MM + 1e-6;
      if (heightMm < min - 1e-6 || tooTall) {
        emitFinding(ctx, el, {
          rule: ENERGY_REMODEL_LINT.ircStairAndGuard,
          severity: "error",
          elementIds: [el.id],
          at: railing.start,
          message: tooTall
            ? `Residential guard ${el.id} also serves as a handrail and exceeds ${limits.handrailMaxIn} in. above the nosings (IRC R312.1.2).`
            : `Residential guard ${el.id} height ${lengthText(heightMm, units)} is below IRC R312.1 minimum ${lengthText(min, units)}${onFlight ? " above the stair nosings" : ""}.`,
        });
      }
      return;
    }

    const stair = asStair(el);
    if (!stair) return;
    screened?.();
    const { start, end, widthMm } = stair;
    const metrics = stairMetrics(elements, stair);
    const riserMm = metrics?.riserMm;
    const treadMm = metrics?.treadMm ?? stair.treadMm;
    const explicitHeadroomMm =
      readNumberValue(elements, el, ENERGY_REMODEL_PARAM.stairHeadroomMm) ??
      readNumberValue(elements, el, "architecture.headroom_mm") ??
      readRawNum(el, "headroomMm");

    const problems: string[] = [];
    if (riserMm !== undefined && riserMm > IRC_MAX_RISER_MM + 0.25) {
      problems.push(`riser ${lengthText(riserMm, units)} > max ${lengthText(IRC_MAX_RISER_MM, units)}`);
    }
    if (treadMm !== undefined && treadMm < IRC_MIN_TREAD_MM - 0.25) {
      problems.push(`tread ${lengthText(treadMm, units)} < min ${lengthText(IRC_MIN_TREAD_MM, units)}`);
    }
    if (widthMm < IRC_MIN_STAIR_WIDTH_MM - 0.25) {
      problems.push(`width ${lengthText(widthMm, units)} < min ${lengthText(IRC_MIN_STAIR_WIDTH_MM, units)}`);
    }
    if (explicitHeadroomMm !== undefined) {
      if (explicitHeadroomMm < IRC_MIN_HEADROOM_MM - 0.25) {
        problems.push(`headroom ${lengthText(explicitHeadroomMm, units)} < min ${lengthText(IRC_MIN_HEADROOM_MM, units)}`);
      }
    } else if (metrics && metrics.z1 !== null) {
      const idx = ircIndexOf(elements);
      let overhead: number | null = null;
      const segments = metrics.flights.length > 0
        ? metrics.flights
        : [{ start, end, z0: metrics.z0 ?? 0, z1: metrics.z1 }];
      for (const seg of segments) {
        const c = findOverheadClearanceMm(elements, idx, seg.start, seg.end, seg.z0, seg.z1);
        if (c !== null && (overhead === null || c < overhead)) overhead = c;
      }
      if (overhead !== null && overhead < IRC_MIN_HEADROOM_MM - 0.25) {
        problems.push(`headroom ${lengthText(overhead, units)} < min ${lengthText(IRC_MIN_HEADROOM_MM, units)}`);
      }
    }

    if (problems.length > 0) {
      emitFinding(ctx, el, {
        rule: ENERGY_REMODEL_LINT.ircStairAndGuard,
        severity: "error",
        elementIds: [el.id],
        at: start,
        message: `Residential stair ${el.id} fails IRC R311.7 screening: ${problems.join("; ")}.`,
      });
    }
  },
};

export const IRC_EXTRA_LINT_RULES: readonly ScreeningRule[] = [
  GARAGE_DWELLING_SEPARATION_RULE,
  PROPERTY_LINE_SEPARATION_RULE,
  IRC_STAIR_AND_GUARD_RULE,
];
