// SPDX-License-Identifier: Apache-2.0
import { cutsStraightEnd, fittingBody, straightPiece, wallProfileStretch, elementLevel, elementTypeValue, fineLengthText, hostLineOf, isLiveElement, openingFillOffsetMm, openingHoleSpan, openingSillMm, organizationOf, phasesCoexist, unitSystemOf, wallBaseAtMm, type BimElement, type ModelState, type RunPoint } from "@permitzip/bim-kernel";
import { solveGraph } from "./geometry/joint-graph";
import { sectionalEnvelope } from "./geometry/sectional-envelope";
import { auditGraph, type Body3 } from "./geometry/joint-graph-witness";
import { sectionalGraphRequest, sectionalPhases } from "./geometry/sectional-motion";

export interface SectionalDuctCheck {
  readonly search: "quick" | "detailed";
  readonly evidence: "none" | "height_bound" | "axial_bound" | "point" | "interval";
  readonly hypotheticalRaiseMm: number;
  readonly doorId: string;
  readonly ductId: string;
  readonly revision: number;
  readonly scope: string;
  readonly state: "blocked" | "separated" | "not_proven";
  readonly envelope: { continuous: true; panelTopBoundMm: number; ductBottomMm: number; verticalGapLowerBoundMm: number } | null;
  /** Strict lower bound along an axis-aligned host; independent of the vertical envelope. */
  readonly axialGapLowerBoundMm?: number;
  readonly reason: string;
  /** Intervals covered by the height bound or queried. Partial intervals also appear in unresolvedPhases. */
  readonly phasesChecked: number;
  readonly phasesTotal: number;
  readonly unresolvedPhases: readonly number[];
  readonly contact: { phase: number; panel: string; travelBand: readonly [number, number] } | null;
  /** The panels against the wall the door hangs on, above the opening. It doesn't change `state`, which is the duct's. Null when the door wasn't read. */
  readonly ownWall: OwnWall | null;
}

export interface OwnWall {
  readonly state: "hits" | "touches" | "clear" | "not_proven";
  /** Signed gap to the nearer separating face during straight lift. Negative means lateral overlap. Null when no header can be reached. */
  readonly gapMm: number | null;
  /** How far the door rises before its top panel is level with the wall above. Null when straight-lift contact is absent or unproven. */
  readonly afterMm: number | null;
  readonly reason: string;
}

/** Supplied by the owner of the fixed geometry. Moves stays independent of
 * the authoring pack and does not assume a particular track section. */
interface SectionalTrack {
  readonly depthMm: number;
  readonly rollerInsetMm: number;
  readonly panelGapMm: number;
  readonly minimumReturnMm: (heightMm: number, radiusMm: number) => number;
}

/** Every ideal panel keeps the same X extent along the roller axis throughout travel.
 * For a cardinal host the signed world coordinates are that axis exactly. Round each
 * source outward before adding (all bounded terms fit in 53 bits at 2^-20 mm).
 * Other host angles still use the vertical bound and graph; do not infer a strict
 * axial certificate from floating-point projected coordinates. */
function axialGap(start: number, end: number, origin: number, offset: number, width: number): number | null {
  if (![start, end, origin, offset, width].every(v => Number.isFinite(v) && Math.abs(v) <= 100_000_000)) return null;
  const scale = 2 ** 20;
  const lower = (mm: number) => Math.floor(mm * scale) / scale;
  const upper = (mm: number) => Math.ceil(mm * scale) / scale;
  const half = Math.ceil(width * (scale / 2)) / scale;
  return Math.max(lower(Math.min(start, end)) - upper(origin) - upper(offset) - half,
    lower(origin) + lower(offset) - half - upper(Math.max(start, end)));
}

/** Read-only, illustrative coordination check. A hit is local to one phase.
 * Separate seed boxes cannot establish continuity through the phase joins. */
export function checkSectionalDuct(model: ModelState, doorId: string, ductId: string, track: SectionalTrack, hypotheticalRaiseMm = 0, search: SectionalDuctCheck["search"] = "quick"): SectionalDuctCheck {
  if (search !== "quick" && search !== "detailed") throw new Error("Choose quick or detailed panel travel.");
  const unresolvedPhases: number[] = [];
  if (![track.depthMm, track.rollerInsetMm, track.panelGapMm].every(Number.isFinite)
    || track.depthMm <= 0 || track.rollerInsetMm < 0 || track.rollerInsetMm > track.depthMm || track.panelGapMm < 0)
    throw new RangeError("Check the track depth, roller inset and panel gap.");
  const dimension = (mm: number) => fineLengthText(mm, unitSystemOf(model));
  const panelThicknessMm = 51, rollerToPanelFaceMm = 25;
  const basis = {
    doorId, ductId, hypotheticalRaiseMm, search, evidence: "none" as SectionalDuctCheck["evidence"], revision: Number(model.revision), phasesChecked: 0, phasesTotal: 0, unresolvedPhases,
    envelope: null as ReturnType<typeof sectionalEnvelope>, ownWall: null as OwnWall | null,
    scope: `Ideal track, panels against one bare straight duct piece only. Assumed ${dimension(panelThicknessMm)} panels, ${dimension(track.panelGapMm)} gaps, ${dimension(rollerToPanelFaceMm)} roller offset, ${dimension(track.depthMm)} track depth and a return as long as the door height. The wall the door hangs on is answered separately. Excludes fitting bodies, hardware, self-contact and other obstacles.`,
  };
  const unknown = (reason: string): SectionalDuctCheck => ({ ...basis, state: "not_proven", reason, contact: null });
  const e = model.elements, door = e[doorId], duct = e[ductId];
  if (!isLiveElement(door) || door.kind !== "opening" || door.openingType !== "door" || door.classId !== "arch.sectional_door")
    return unknown("Select a sectional door. In Showcase use OH-1 on A-109.");
  if (!isLiveElement(duct) || duct.kind !== "run_segment" || duct.domain !== "duct" || duct.size.shape !== "rect" || duct.insulation || duct.flex)
    return unknown("Select a bare rectangular duct segment.");
  const wall = e[door.hostId];
  if (!isLiveElement(wall) || wall.kind !== "wall") return unknown("The opening needs a straight wall.");
  const org = organizationOf(model);
  if (!phasesCoexist(org, door, duct) || !phasesCoexist(org, wall, door) || !phasesCoexist(org, wall, duct))
    return unknown("The door, host wall and duct must exist in the same construction phase.");
  const line = hostLineOf(wall, e), level = elementLevel(e, wall);
  if (!line || !level || level.id !== duct.levelId) return unknown("Use a wall and duct on the same level.");
  const value = (key: string) => elementTypeValue(e, door, "architecture.sectional_" + key);
  const sections = value("section_count"), radius = value("track_radius_mm"), lift = value("high_lift_mm");
  if (value("lift_type") !== "high_lift" || typeof sections !== "number" || !Number.isInteger(sections)
    || sections < 1 || sections > 6 || typeof radius !== "number" || typeof lift !== "number"
    || ![radius, lift, door.width, door.height, line.widthMm].every(v => Number.isFinite(v) && v > 0)
    || door.height / sections <= track.panelGapMm) return unknown("Supply a high-lift track radius, lift and one to six sections.");
  const backroom = elementTypeValue(e, door, "architecture.keep_out_backroom_mm");
  const ownStandoff = value("track_standoff_mm");
  if (ownStandoff !== undefined && ownStandoff !== null && (typeof ownStandoff !== "number" || !Number.isFinite(ownStandoff) || ownStandoff <= 0))
    return unknown("Give the track stand-off as a distance above zero from the wall.");
  const standoff = typeof ownStandoff === "number" ? ownStandoff : track.rollerInsetMm;
  // A track further off the wall also carries its return further into the room.
  const requiredReturn = track.minimumReturnMm(door.height, radius) + standoff - track.rollerInsetMm;
  if (typeof backroom !== "number" || !Number.isFinite(backroom) || !Number.isFinite(requiredReturn)
    || requiredReturn <= 0 || backroom < requiredReturn)
    return unknown("Verify the modeled backroom covers the track bend and full horizontal return.");
  const dx = line.end.x - line.start.x, dy = line.end.y - line.start.y, length = Math.hypot(dx, dy);
  const across = openingFillOffsetMm(door) ?? 0;
  const side = door.values?.["host.side"] === -1 ? -1 : 1;
  const { start: authoredStart, end: authoredEnd, size } = duct;
  if (!(length > 0) || authoredStart.z !== authoredEnd.z || (authoredEnd.x - authoredStart.x) * dy !== (authoredEnd.y - authoredStart.y) * dx)
    return unknown("Use a horizontal segment parallel to the door wall.");
  // The authored route axis extends into adjacent fittings, whose own bodies are
  // not the selected straight piece. The kernel uses the same straightPiece in
  // drawing solids and clash checks. Its zero default is not proof of a missing
  // or unresolved fitting, so validate fitted ends before accepting cutbacks.
  const participants: BimElement[] = [door, wall, duct];
  const faces: Partial<Record<"start" | "end", RunPoint>> = {};
  let piece: ReturnType<typeof straightPiece>;
  try {
    for (const end of ["start", "end"] as const) {
      const link = duct.links[end];
      if (!link) continue;
      const other = e[link.elementId];
      if (!isLiveElement(other)) return unknown("A connected duct end is missing or unsupported.");
      if (other.kind !== "run_fitting") continue;
      // Both cutbacks must be available in the same phase as the door and its wall.
      if (participants.some((element) => !phasesCoexist(org, element, other)))
        return unknown("The duct fittings, segment, door and wall must exist in the same construction phase.");
      participants.push(other);
      const port = other.ports.find(p => p.id === link.port);
      if (other.domain !== "duct" || other.levelId !== duct.levelId
        || !cutsStraightEnd(other) || port?.link?.elementId !== duct.id || port.link.port !== end)
        return unknown("The fitted duct end has no supported straight-piece geometry.");
      const body = fittingBody(e, other), takeoff = body.takeoffs[link.port], face = body.faces[link.port];
      if (!body.family || (other.family !== undefined && body.family.id !== other.family)
        || (!body.tubes.length && !body.plates.length) || !face
        || typeof takeoff !== "number" || !Number.isFinite(takeoff) || takeoff <= 0)
        return unknown("The fitted duct end has no supported straight-piece geometry.");
      faces[end] = face.center;
    }
    piece = straightPiece(e, duct);
  } catch {
    return unknown("Could not resolve the selected straight duct's fitting cutbacks.");
  }
  const { start: a, end: b } = piece;
  if (![piece.lengthMm, piece.cutStart, piece.cutEnd, a.x, a.y, a.z, b.x, b.y, b.z].every(Number.isFinite)
    || piece.lengthMm <= 0 || piece.cutStart < 0 || piece.cutEnd < 0 || a.z !== b.z)
    return unknown("The selected straight duct has no supported positive-length geometry.");
  for (const end of ["start", "end"] as const) {
    const face = faces[end], tip = piece[end];
    if (face && ![face.x, face.y, face.z].every(Number.isFinite))
      return unknown("The fitting face is not resolved.");
    if (face && Math.hypot(face.x - tip.x, face.y - tip.y, face.z - tip.z) > 1e-6)
      return unknown("The fitting face does not match the selected straight duct end.");
  }
  const x = (a.x + b.x) / 2 - line.start.x, y = (a.y + b.y) / 2 - line.start.y;
  const base = wallBaseAtMm(wall, door.offset), sill = openingSillMm(door, e);
  if (!Number.isFinite(hypotheticalRaiseMm) || hypotheticalRaiseMm < 0 || hypotheticalRaiseMm > 100_000_000)
    return unknown("Supply a finite duct rise from 0 to 100,000,000 mm.");
  const center = a.z + hypotheticalRaiseMm;
  const z = center - base - sill;
  const span = piece.lengthMm;
  if (![span, size.width, size.height].every(v => Number.isFinite(v) && v > 0)
    || ![x, y, z, length, door.offset].every(Number.isFinite)) return unknown("Check the duct dimensions and wall placement.");
  const obstacle: Body3 = { id: "duct", frame: -1, shape: { kind: "box",
    center: [((x * dx + y * dy) / length - door.offset) / 1000, side * ((y * dx - x * dy) / length - across) / 1000, z / 1000],
    half: [span / 2000, size.width / 2000, size.height / 2000] } };
  const spec = { openingWidthMm: door.width, openingHeightMm: door.height, sections, trackRadiusMm: radius,
    highLiftMm: lift, horizontalRunMm: door.height, trackLineYMm: line.widthMm / 2 + standoff,
    panelThicknessMm, rollerToPanelFaceMm, panelGapMm: track.panelGapMm };
  basis.envelope = sectionalEnvelope(spec, a.z, size.height, base, sill, hypotheticalRaiseMm);
  const header = openingHoleSpan(door, e).hi;
  const profile = wallProfileStretch(wall, door.offset - door.width / 2, door.offset + door.width / 2, wall.height);
  const above = profile.reduce((top, p) => Math.max(top, p.leftTopMm ?? p.topMm, p.rightTopMm ?? p.topMm), -Infinity);
  const relativeTop = above - base - sill;
  const firstRise = header - sill - door.height + track.panelGapMm / 2;
  const offset = standoff + side * across;
  const insideGap = offset - rollerToPanelFaceMm - panelThicknessMm;
  const outsideGap = rollerToPanelFaceMm - offset - line.widthMm;
  const gapMm = Math.max(insideGap, outsideGap);
  const needs = dimension(rollerToPanelFaceMm + panelThicknessMm);

  // At any panel point no higher than the wall, the upper roller is at most a
  // chord length higher. The face offset moves points up and back. Before the
  // crown, a roller's advance around the bend is R - sqrt(R² - rise²), bounded
  // above by rise² / R. Clearance at the opposite face alone isn't sufficient.
  const rise = Math.max(0, relativeTop + door.height / sections - door.height - lift);
  const outsideClear = rise < radius && -line.widthMm - offset > rise * rise / radius + 1e-6;
  const fullDepth = profile.some(p => Math.min(p.leftTopMm ?? p.topMm, p.rightTopMm ?? p.topMm) > base + header);
  if (above <= base + header) {
    basis.ownWall = { state: "clear", gapMm: null, afterMm: null, reason: "The wall doesn't rise above the opening cut." };
  } else if (basis.envelope && header - sill > basis.envelope.panelTopBoundMm) {
    basis.ownWall = { state: "clear", gapMm: null, afterMm: null, reason: "The header starts above the full panel sweep." };
  } else if (insideGap > 0 || outsideClear) {
    basis.ownWall = { state: "clear", gapMm, afterMm: null,
      reason: outsideClear ? "The panels stay beyond the opposite wall face until above the wall." : `The panels pass ${dimension(gapMm)} off the wall above the opening.` };
  } else if (outsideGap >= 0 || firstRise >= lift || !fullDepth) {
    basis.ownWall = { state: "not_proven", gapMm, afterMm: null, reason: "The straight lift alone cannot establish contact or clearance. Check the header profile and track bend." };
  } else {
    basis.ownWall = { state: gapMm < 0 ? "hits" : "touches", gapMm, afterMm: firstRise,
      reason: `${gapMm < 0 ? `After ${dimension(firstRise)} of travel the top panel runs into the wall above the opening.` : "The panels touch the wall above the opening."} These panels need the rollers more than ${needs} inside the wall face. Set the track stand-off on the door type from the manufacturer's track.` };
  }
  const phases = sectionalPhases(spec);
  basis.phasesTotal = phases.length;
  // Height and axial bounds are independent sufficient checks across every phase.
  // Keep the existing height evidence when it establishes a strict gap.
  const widthGap = dy === 0
    ? axialGap(Math.sign(dx) * a.x, Math.sign(dx) * b.x, Math.sign(dx) * line.start.x, door.offset, door.width)
    : dx === 0
      ? axialGap(Math.sign(dy) * a.y, Math.sign(dy) * b.y, Math.sign(dy) * line.start.y, door.offset, door.width)
      : null;
  if (basis.envelope && basis.envelope.verticalGapLowerBoundMm > 0) {
    basis.evidence = "height_bound";
    basis.phasesChecked = phases.length;
    return { ...basis, state: "separated", contact: null,
      reason: "The continuous height bound covers every phase. The duct stays strictly above the ideal panel sweep." };
  }
  if (widthGap !== null && widthGap >= 0) {
    basis.evidence = "axial_bound";
    basis.phasesChecked = phases.length;
    if (widthGap > 0) return { ...basis, state: "separated", contact: null, axialGapLowerBoundMm: widthGap,
      reason: "The selected straight duct is strictly beyond the panels along their roller axis in every phase. Fitting bodies are not checked." };
    unresolvedPhases.push(...phases.map((_, i) => i + 1));
    return { ...unknown("The axial bound reaches the panel edge. A zero gap cannot prove separation."), axialGapLowerBoundMm: widthGap };
  }
  // A zero vertical gap rules out penetration but cannot certify strict separation.
  if (basis.envelope && basis.envelope.verticalGapLowerBoundMm === 0) {
    basis.evidence = "height_bound";
    basis.phasesChecked = phases.length;
    unresolvedPhases.push(...phases.map((_, i) => i + 1));
    return unknown("The height bound reaches the duct. A zero gap cannot prove separation.");
  }
  // A point can witness a collision, never a clear interval. Replay against all
  // panels at each phase midpoint before attempting the full interval search.
  // If it hits, keep every partially visited phase unresolved in the receipt.
  for (const probe of search === "quick" ? [true, false] : [false]) {
    basis.evidence = probe ? "point" : "interval";
    basis.phasesChecked = 0;
    unresolvedPhases.length = 0;
    for (const [i, phase] of phases.entries()) {
      const mid = (phase.sTop[0] + phase.sTop[1]) / 2;
      const request = sectionalGraphRequest(spec, phase, { ...(probe ? { range: [mid, mid] as const } : {}), fromSection: 1, obstacles: [obstacle], maxDepth: 18, maxLeaves: 400 });
      // Replay plain wire data in the receiving realm, against the original question.
      const result = auditGraph(JSON.parse(JSON.stringify(solveGraph(request))), request);
      basis.phasesChecked++;
      if (result.status !== "ok" || result.unpaired.length || request.graph.pairs.length !== sections)
        return unknown("Could not replay the complete panel and duct comparison.");
      const hit = result.hit === null ? undefined : result.cells[result.hit];
      if (probe || result.open.length || (hit && hit.outcome !== "contact")) unresolvedPhases.push(i + 1);
      if (hit?.outcome === "contact" && hit.pair !== null) {
        const pair = request.graph.pairs[hit.pair];
        const panel = pair && request.graph.bodies[pair[0]]?.id;
        const band = hit.drivers[0];
        if (!panel || !band) return unknown("The contact has no matching panel or travel band.");
        const [lo, hi] = phase.sTop, [start, end] = phase.travel;
        const travel = (s: number) => start + (s - lo) * (end - start) / (hi - lo);
        return { ...basis, state: "blocked", reason: probe
            ? "Contact at one replayed midpoint. Earlier motion remains unresolved. Choose detailed search for interval checks."
            : "Contact within this interval. Earlier travel may be unresolved.",
          contact: { phase: i + 1, panel, travelBand: [travel(band[0]), travel(band[1])] } };
      }
    }
  }
  return unknown(unresolvedPhases.length ? "Some phase checks remain unresolved."
    : "No witnessed contact. The height bound does not establish separation over the entire motion.");
}
