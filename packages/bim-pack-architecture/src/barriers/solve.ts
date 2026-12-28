// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import {
  aabbOverlap, distance, edgeFall, edgeTouches, elementName, growAabb, lappedEdges, leadsBehind, p3, partOfEdge, sheetLaps, sideOfPanel, uncoveredStretches,
  type Convex, type LappedEdge, type P3, type Severity, type SheetEdge, type SheetLap, type Stretch,
} from "@permitzip/bim-lint";
import { ENDS_THAT_REACH, OPEN_ENDS, SEALING_BONDS, readBarriers, type BarrierEdge, type BarrierEnd, type BarrierLap } from "./records";
import { pieceShape, reachBodies, type NamedEdge, type PieceShape } from "./shapes";

/**
 * The barrier pieces of a model, measured against each other: how far each
 * stated lap really laps, whether it sheds, where an edge is left bare, and
 * the order the laps put the work in. The checks, the script read and the
 * Showcase all read this one answer.
 */

/** Sheets drawn this close (1/8 in.) lie on each other. One modelled flat over two others stands off by their thickness. */
export const CONTACT_MM = 3.5;
/** A measured lap this much under the required one is rounding. */
const LAP_ROUNDING_MM = 0.5;
/** A bare length this short is where two edges meet, not a gap. */
const LEAST_GAP_MM = 5;

export type BarrierRule =
  | "barrier-reversed-lap" | "barrier-short-lap" | "barrier-gap" | "barrier-edge-no-end" | "barrier-open-edge-uphill" | "barrier-lap-not-sealed"
  | "barrier-drawn-other-way" | "barrier-not-compatible" | "barrier-install-loop" | "barrier-piece-missing";

export interface BarrierFinding {
  readonly rule: BarrierRule;
  readonly severity: Severity;
  /** The record it is reported on, then the elements a person would look at. */
  readonly recordId: string;
  readonly elementIds: readonly string[];
  /** Which edge, when a record can have the same finding on several. */
  readonly subject?: string;
  readonly at: P3;
  readonly message: string;
  readonly hint: string;
}

/** Something the model doesn't say, so a check could not be made. Never a pass. */
export interface BarrierNotChecked {
  readonly what: "required_lap" | "compatibility" | "bond" | "weather_side" | "shape" | "lap_length";
  readonly recordId: string;
  readonly message: string;
}

export interface MeasuredLap {
  readonly record: BarrierLap;
  readonly over: PieceShape;
  readonly under: PieceShape;
  /** The shortest place, and null when no edge of the under piece faces an edge of the over one (a patch in the middle of a sheet). */
  readonly lapMm: number | null;
  readonly runMm: number;
  readonly areaMm2: number;
  readonly at: P3 | null;
  /** How the lap lies: across the fall, along it, or on a level surface. */
  readonly lies: "across" | "along" | "level" | null;
}

export interface EdgeRun {
  readonly piece: string;
  readonly side: BarrierEdge;
  readonly openingId?: string;
  readonly lengthMm: number;
  readonly lappedMm: number;
  /** Length by stated end. */
  readonly ends: Readonly<Record<string, number>>;
  readonly bareMm: number;
}

export interface InstallStep {
  readonly step: number;
  readonly action: "install" | "close_lap";
  readonly pieceId: string;
  /** For `close_lap`: the lap that is laid down. */
  readonly lapId?: string;
  readonly text: string;
}

export interface BarrierSolution {
  readonly pieces: readonly PieceShape[];
  readonly byId: ReadonlyMap<string, PieceShape>;
  readonly laps: readonly MeasuredLap[];
  readonly ends: readonly BarrierEnd[];
  readonly edges: readonly EdgeRun[];
  readonly order: readonly InstallStep[];
  readonly findings: readonly BarrierFinding[];
  readonly notChecked: readonly BarrierNotChecked[];
}

const middle = (a: P3, b: P3): P3 => p3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
const midOf = (e: { readonly from: P3; readonly to: P3 }): P3 => middle(e.from, e.to);
const centreOf = (s: PieceShape | undefined): P3 => (s?.box ? middle(s.box.min, s.box.max) : p3(0, 0, 0));
const lengthOf = (stretches: readonly Stretch[], edge: { readonly lengthMm: number }): number => stretches.reduce((sum, [a, b]) => sum + (b - a) * edge.lengthMm, 0);
const controls = (s: PieceShape, what: string): boolean => s.piece.controls.includes(what);
const share = (a: PieceShape, b: PieceShape, ...what: readonly string[]): boolean => what.some((w) => controls(a, w) && controls(b, w));
const gapBetween = (a: readonly Convex[], b: readonly Convex[]): number => a.reduce((least, x) => b.reduce((l, y) => Math.min(l, distance(x, y)), least), Infinity);
const nearBoxes = (a: PieceShape, b: PieceShape): boolean => a.box !== null && b.box !== null && aabbOverlap(growAabb(a.box, CONTACT_MM), b.box);
const elementsOf = (...shapes: readonly (PieceShape | undefined)[]): string[] => [...new Set(shapes.flatMap((s) => (s?.element ? [s.element.id] : [])))];

function solve(model: ModelState): BarrierSolution {
  const { elements } = model;
  const records = readBarriers(elements);
  const units = unitSystemOf(model);
  const long = (mm: number) => lengthText(mm, units);
  const pieces = records.pieces.map((p) => pieceShape(elements, p));
  const byId = new Map(pieces.map((s) => [s.piece.id, s]));
  const findings: BarrierFinding[] = [];
  const notChecked: BarrierNotChecked[] = [];
  const openingName = (id: string | undefined): string => {
    const el = id === undefined ? undefined : elements[id];
    return el?.kind === "opening" ? ` at ${el.openingType} ${el.mark ?? el.id}` : "";
  };

  for (const s of pieces) {
    if (!s.element) {
      findings.push({ rule: "barrier-piece-missing", severity: "error", recordId: s.piece.id, elementIds: [], at: centreOf(s), message: `${s.label}: ${s.problem ?? "its element is gone"}`, hint: "put the piece back, or delete its barrier record and its laps" });
    } else if (s.problem !== undefined) {
      notChecked.push({ what: "shape", recordId: s.piece.id, message: `${s.label} has nothing to measure: ${s.problem}` });
    } else if (controls(s, "water") && !s.weatherKnown) {
      notChecked.push({ what: "weather_side", recordId: s.piece.id, message: `Nothing says which side of ${s.label} faces the weather. Name what it is put on (substrate), or set the wall's exterior side` });
    }
  }

  const endsOf = new Map<string, BarrierEnd[]>();
  const reaches = new Map<string, ReturnType<typeof reachBodies>>();
  const reach = (id: string) => {
    const piece = byId.get(id);
    if (piece) return { bodies: piece.bodies, label: piece.label };
    if (!reaches.has(id)) reaches.set(id, reachBodies(elements, id));
    return reaches.get(id) ?? null;
  };
  for (const end of records.ends) {
    const list = endsOf.get(end.piece);
    if (list) list.push(end);
    else endsOf.set(end.piece, [end]);
  }

  // Laps.
  const lappedBy = new Map<string, { readonly by: PieceShape; readonly over: boolean; readonly lap: BarrierLap }[]>();
  const partner = (id: string, entry: { readonly by: PieceShape; readonly over: boolean; readonly lap: BarrierLap }) => { const list = lappedBy.get(id); if (list) list.push(entry); else lappedBy.set(id, [entry]); };
  const measured: { readonly lap: MeasuredLap; readonly overOn: readonly LappedEdge[]; readonly underOn: readonly LappedEdge[] }[] = [];
  for (const record of records.laps) {
    const over = byId.get(record.over), under = byId.get(record.under);
    if (!over || !under) {
      findings.push({ rule: "barrier-piece-missing", severity: "error", recordId: record.id, elementIds: elementsOf(over, under), at: centreOf(over ?? under), message: `The lap ${record.id} names ${over ? record.under : record.over}, which is gone`, hint: "delete the lap, or state it again between the pieces that are there" });
      continue;
    }
    partner(over.piece.id, { by: under, over: false, lap: record });
    partner(under.piece.id, { by: over, over: true, lap: record });
    if (over.problem !== undefined || under.problem !== undefined) continue;
    const overOn = lappedEdges(over.edges, under.panels, CONTACT_MM), underOn = lappedEdges(under.edges, over.panels, CONTACT_MM);
    const laps = sheetLaps(over, under, CONTACT_MM);
    const least = laps.reduce<SheetLap | null>((best, l) => (best && best.lapMm <= l.lapMm ? best : l), null);
    const falls = [...overOn, ...underOn].map((l) => edgeFall(l.edge).fall);
    measured.push({
      overOn, underOn,
      lap: {
        record, over, under, lapMm: least ? Math.max(0, least.lapMm) : null, at: least?.at ?? (overOn[0] ? midOf(overOn[0].edge) : underOn[0] ? midOf(underOn[0].edge) : null),
        runMm: laps.reduce((sum, l) => sum + l.runMm, 0), areaMm2: laps.reduce((sum, l) => sum + l.runMm * Math.max(0, l.lapMm), 0),
        lies: falls.length === 0 ? null : falls.includes("level") ? "level" : falls.some((f) => f !== "side") ? "across" : "along",
      },
    });
  }

  for (const { lap, overOn, underOn } of measured) {
    const { record, over, under } = lap;
    const ids = elementsOf(over, under);
    const at = lap.at ?? centreOf(over);
    const say = (rule: BarrierRule, severity: Severity, message: string, hint: string, where: P3 = at) => findings.push({ rule, severity, recordId: record.id, elementIds: ids, at: where, message, hint });
    const later = (what: BarrierNotChecked["what"], message: string) => notChecked.push({ what, recordId: record.id, message });

    if (overOn.length === 0 && underOn.length === 0) {
      const gap = gapBetween(over.bodies, under.bodies);
      if (gap > CONTACT_MM) say("barrier-gap", "error", `${over.label} doesn't reach ${under.label}: ${long(gap)} apart`, "move or lengthen one of them so they lap");
      else say("barrier-short-lap", "error", `${over.label} meets ${under.label} but lies nowhere on it, so there is no lap`, "lengthen one of them so they lap flat, or state the edge's end instead of a lap");
    } else if (record.requiredMm === null) {
      later("required_lap", `Nobody states how far ${over.label} must lap ${under.label}${lap.lapMm === null ? "" : `. It laps ${long(lap.lapMm)}`}`);
    } else if (lap.lapMm === null) {
      later("lap_length", `${over.label} lies on ${under.label}, but no edge of one faces an edge of the other, so its lap has no length to compare with ${long(record.requiredMm)}`);
    } else if (lap.lapMm < record.requiredMm - LAP_ROUNDING_MM) {
      say("barrier-short-lap", "error", `${over.label} laps ${under.label} ${long(lap.lapMm)}. ${long(record.requiredMm)} is required (${record.basis})`, "lengthen the piece until the lap measures the required length");
    }

    // Drawn the other way round. A sheet that is folded back later can't be drawn flat on both sides of what goes under it.
    // Bent sheets cross at their corners, so what most of the lap shows decides.
    const drawnUnder = [...overOn.filter((l) => l.drawn === -1), ...underOn.filter((l) => l.drawn === 1)];
    const drawnOver = [...overOn.filter((l) => l.drawn === 1), ...underOn.filter((l) => l.drawn === -1)];
    const run = (list: readonly LappedEdge[]) => list.reduce((sum, l) => sum + l.edge.lengthMm, 0);
    if (!record.foldedBack && run(drawnUnder) > run(drawnOver)) {
      say("barrier-drawn-other-way", "warning", `${over.label} is stated to go over ${under.label}, but it is modelled behind it`, "move the body outside, or swap over and under in the lap", drawnUnder[0] ? midOf(drawnUnder[0].edge) : at);
    }

    const sealed = SEALING_BONDS.has(record.bond);
    if (share(over, under, "water") && over.weatherKnown && under.weatherKnown) {
      // Water runs down the lower face onto an edge that faces uphill, unless something else covers that edge.
      const cover = (lappedBy.get(over.piece.id) ?? []).filter((p) => p.over && p.by !== under && controls(p.by, "water")).flatMap((p) => p.by.bodies);
      // So does the cap or the next length its edge is stated to stop at, where that is really there.
      const held: Convex[] = [];
      for (const end of endsOf.get(over.piece.id) ?? []) {
        if (end.to === undefined || end.to === under.piece.id) continue;
        if (end.how === "under_cap" || end.how === "continuous") cover.push(...(reach(end.to)?.bodies ?? []));
        else if (end.how === "sealed" || end.how === "welded") held.push(...(reach(end.to)?.bodies ?? []));
      }
      const without = (edges: readonly SheetEdge[], bodies: readonly Convex[]) => edges.flatMap((edge) =>
        uncoveredStretches([[0, 1]], edgeTouches(edge, bodies, CONTACT_MM), LEAST_GAP_MM / edge.lengthMm).map((s) => partOfEdge(edge, s)));
      const caught = without(overOn.filter((l) => leadsBehind(edgeFall(l.edge).fall, true)).map((l) => l.edge), cover);
      const [first] = caught;
      if (first) {
        // Held only by its seal: worth a look. A weld makes the two sheets one, so that is only a note.
        const seal = sealed ? `${record.bond} bond` : without(caught, held).length === 0 ? "seal along that edge" : null;
        say("barrier-reversed-lap", record.bond === "welded" ? "info" : seal ? "warning" : "error",
          `${over.label} laps over ${under.label}, but ${long(caught.reduce((sum, e) => sum + e.lengthMm, 0))} of its edge faces uphill, so water running down gets behind it${seal ? ` if the ${seal} fails` : ""}`,
          `tuck that edge under ${under.label}, or cover it with the next piece up`, midOf(first));
      }
    }

    const holds = lap.lies === "level" && share(over, under, "water") ? "level, so water can stand on it" : share(over, under, "air", "vapor") ? "part of the air or vapor control" : null;
    if (holds && !sealed) {
      if (record.bond) say("barrier-lap-not-sealed", "warning", `The lap of ${over.label} over ${under.label} is ${holds}, and its ${record.bond} bond doesn't seal`, "seal, adhere or weld the lap, or put that control on another piece");
      else later("bond", `The lap of ${over.label} over ${under.label} is ${holds}, and nothing says how it is held`);
    }
    if (record.compatible === false) say("barrier-not-compatible", "error", `${over.label} may not touch ${under.label} (${record.compatibleBasis})`, "change one material, or put a piece between them that suits both");
    else if (record.compatible === null) later("compatibility", `Nobody states whether ${over.label} and ${under.label} may touch`);
  }

  // Edges: every free one is lapped, has a stated end, or is bare.
  const runs: EdgeRun[] = [];
  for (const end of records.ends) {
    if (!byId.has(end.piece)) findings.push({ rule: "barrier-piece-missing", severity: "error", recordId: end.id, elementIds: [], at: p3(0, 0, 0), message: `The edge end ${end.id} is for ${end.piece}, which is gone`, hint: "delete it" });
    else if (end.to !== undefined && !reach(end.to)) findings.push({ rule: "barrier-piece-missing", severity: "error", recordId: end.id, elementIds: elementsOf(byId.get(end.piece)), at: centreOf(byId.get(end.piece)), message: `${byId.get(end.piece)?.label ?? end.piece} ends at ${end.to}, which is gone`, hint: "say what the edge ends at now" });
  }

  for (const s of pieces) {
    if (s.problem !== undefined) continue;
    const mine = lappedBy.get(s.piece.id) ?? [];
    const stated = endsOf.get(s.piece.id) ?? [];
    const partners = mine.flatMap((p) => p.by.bodies);
    // Another layer of the same wall lies along every edge of this one. That is not a joint.
    const neighbours = pieces.filter((o) => o.piece.elementId !== s.piece.elementId && o.problem === undefined && !mine.some((m) => m.by === o) && nearBoxes(s, o));
    const groups = new Map<string, NamedEdge[]>();
    for (const edge of s.edges) {
      const k = `${edge.side} ${edge.openingId ?? ""}`;
      const list = groups.get(k);
      if (list) list.push(edge);
      else groups.set(k, [edge]);
    }
    // Edges nobody has said anything about: one finding for each place (the outline, an opening, a neighbour), not each side.
    const unsaid = new Map<string, { readonly openingId: string | undefined; readonly touching: PieceShape | undefined; readonly sides: string[]; run: number; longest: NamedEdge }>();
    const note = (openingId: string | undefined, touching: PieceShape | undefined, side: string, at: NamedEdge, run: number) => {
      const k = `${openingId ?? ""} ${touching?.piece.id ?? ""}`;
      const known = unsaid.get(k);
      if (!known) return void unsaid.set(k, { openingId, touching, sides: [side], run, longest: at });
      if (!known.sides.includes(side)) known.sides.push(side);
      known.run += run;
      if (at.lengthMm > known.longest.lengthMm) known.longest = at;
    };
    for (const group of groups.values()) {
      const [first] = group;
      if (!first) continue;
      const { side, openingId } = first;
      const subject = openingId === undefined ? side : `${side} ${openingId}`;
      const edge = `${side} edge of ${s.label}${openingName(openingId)}`;
      const where = `the ${edge}`, Where = `The ${edge}`;
      // What is said of the sheet's outline is not said of its openings: a drained bottom edge is not a window's head.
      const own = stated.find((e) => e.edges.includes(side) && e.openingId === openingId);
      let lengthMm = 0, lappedMm = 0, endedMm = 0, damMm = 0;
      const bare: NamedEdge[] = [];
      for (const edge of group) {
        const lapped = edgeTouches(edge, partners, CONTACT_MM);
        const rest = uncoveredStretches([[0, 1]], lapped, LEAST_GAP_MM / edge.lengthMm);
        lengthMm += edge.lengthMm;
        lappedMm += edge.lengthMm - lengthOf(rest, edge);
        // An end dam is a turned-up leaf, and all of its own edges are the dam's.
        if (!own && stated.some((e) => e.how === "end_dam" && e.openingId === openingId && edge.leaf !== undefined && e.edges.includes(edge.leaf))) {
          damMm += lengthOf(rest, edge);
          continue;
        }
        bare.push(...rest.map((r) => ({ ...edge, ...partOfEdge(edge, r) })));
      }
      if (own) {
        endedMm = bare.reduce((sum, e) => sum + e.lengthMm, 0);
        const say = (rule: BarrierRule, severity: Severity, at: P3, message: string, hint: string) => findings.push({ rule, severity, recordId: own.id, elementIds: elementsOf(s), subject, at, message, hint });
        const to = own.to === undefined ? null : reach(own.to);
        if (to && (ENDS_THAT_REACH.has(own.how) || own.to !== undefined)) {
          const short = bare.flatMap((e) => uncoveredStretches([[0, 1]], edgeTouches(e, to.bodies, CONTACT_MM), LEAST_GAP_MM / e.lengthMm).map((r) => partOfEdge(e, r)));
          const [open] = short;
          if (open && to.bodies.length === 0) notChecked.push({ what: "shape", recordId: own.id, message: `${Where} ends at ${to.label}, which has no body to measure to` });
          else if (open) {
            const run = short.reduce((sum, e) => sum + e.lengthMm, 0);
            say("barrier-gap", "error", midOf(open), `${long(run)} of ${where} doesn't reach ${to.label}, where it is stated to end`, "lengthen the piece, or state what that length ends at");
          }
        }
        if (OPEN_ENDS.has(own.how) && controls(s, "water") && s.weatherKnown) {
          const up = bare.find((e) => edgeFall(e).fall === "uphill");
          if (up) say("barrier-open-edge-uphill", "error", midOf(up), `${Where} is left open and faces uphill, so water running down gets behind it`, "lap the next piece over it, or seal it");
        }
      } else if (s.piece.controls.some((c) => c !== "thermal")) {
        // A bare length that lies against a piece nobody named is a joint nobody stated. Only what has nothing at it is open.
        const open: NamedEdge[] = [];
        for (const e of bare) {
          const met = neighbours.flatMap((o) => { const at = edgeTouches(e, o.bodies, CONTACT_MM); return at.length > 0 ? [{ o, at }] : []; });
          const rest = uncoveredStretches([[0, 1]], met.flatMap((m) => m.at), LEAST_GAP_MM / e.lengthMm);
          open.push(...rest.map((r) => ({ ...e, ...partOfEdge(e, r) })));
          const most = met.reduce<(typeof met)[number] | null>((best, m) => (best && lengthOf(best.at, e) >= lengthOf(m.at, e) ? best : m), null);
          if (most && e.lengthMm - lengthOf(rest, e) > LEAST_GAP_MM) note(openingId, most.o, side, e, e.lengthMm - lengthOf(rest, e));
        }
        const [one, ...more] = open;
        if (one) {
          const run = open.reduce((sum, e) => sum + e.lengthMm, 0);
          const longest = more.reduce((best, e) => (e.lengthMm > best.lengthMm ? e : best), one);
          if (lappedMm > LEAST_GAP_MM) {
            findings.push({ rule: "barrier-gap", severity: "error", recordId: s.piece.id, elementIds: elementsOf(s), subject, at: midOf(longest), message: `${long(run)} of ${where} is bare: the next piece covers only part of it`, hint: "lengthen the next piece, add the missing one, or state how that length ends" });
          } else note(openingId, undefined, side, longest, run);
        }
      }
      const bareMm = own ? 0 : bare.reduce((sum, e) => sum + e.lengthMm, 0);
      runs.push({ piece: s.piece.id, side, ...(openingId === undefined ? {} : { openingId }), lengthMm, lappedMm, ends: own && endedMm > 0 ? { [own.how]: endedMm } : damMm > 0 ? { end_dam: damMm } : {}, bareMm });
    }
    for (const { openingId, touching, sides, run, longest } of unsaid.values()) {
      const several = sides.length > 1;
      const edges = `the ${sides.join(", ")} edge${several ? "s" : ""} of ${s.label}${openingName(openingId)}`;
      const say = (rule: BarrierRule, severity: Severity, message: string, hint: string) =>
        findings.push({ rule, severity, recordId: s.piece.id, elementIds: elementsOf(s, touching), subject: [openingId ?? "outline", ...sides].join(" "), at: midOf(longest), message, hint });
      if (touching) say("barrier-edge-no-end", "warning", `${edges[0]?.toUpperCase()}${edges.slice(1)} ${several ? "lie" : "lies"} against ${touching.label}, but no lap or end is stated there`, "state which goes over with barriers.lap, or how the edge ends with barriers.end");
      else if (openingId !== undefined) say("barrier-gap", "error", `Nothing covers ${edges} (${long(run)})`, "add the flashing or sealant there and state its lap, or state how the edge ends");
      else say("barrier-edge-no-end", "warning", `Nothing says how ${edges} ${several ? "end" : "ends"} (${long(run)})`, "state it with barriers.end, or lap another piece");
    }
  }

  const order = installOrder(pieces, records.laps, byId, findings);
  return { pieces, byId, laps: measured.map((m) => m.lap), ends: records.ends, edges: runs, order, findings, notChecked };
}

/**
 * Which of two pieces goes in first by where they are drawn, when `on` is a layer: -1 `on` first, 1 `piece` first, 0 when
 * they don't lie one behind the other. Layers go on from the structure outward, or inward on its inner side; with no
 * structure named, from the inside out.
 */
function firstByPlace(piece: PieceShape, on: PieceShape): -1 | 0 | 1 {
  const [layer] = on.panels;
  if (!layer) return 0;
  const n = layer.normal, core = on.coreAt;
  const pastCore = (p: P3) => (core ? Math.sign((p.x - core.x) * n.x + (p.y - core.y) * n.y + (p.z - core.z) * n.z) : 1);
  // Every panel of one layer is in one plane, and two layers of one wall are cut alike.
  const same = piece.piece.elementId === on.piece.elementId;
  const [own] = piece.panels;
  const sides = (same ? (own ? [own] : []) : piece.panels).flatMap((p) => (same ? [layer] : on.panels).flatMap((q) => {
    const side = sideOfPanel(p, q);
    // Something on the other face of the wall waits for nothing on this one.
    return side === 0 || pastCore(p.centre) !== pastCore(q.centre) ? [] : [side * pastCore(q.centre)];
  }));
  const [first] = sides;
  return first === undefined || sides.some((x) => x !== first) ? 0 : first > 0 ? -1 : 1;
}

/** Under before over, what a piece is put on before the piece, and the layers of a wall as they lie. A lap folded back is its own step, once what goes under it is in. */
function installOrder(pieces: readonly PieceShape[], laps: readonly BarrierLap[], byId: ReadonlyMap<string, PieceShape>, findings: BarrierFinding[]): InstallStep[] {
  const label = (id: string) => byId.get(id)?.label ?? id;
  type Task = { readonly key: string; readonly pieceId: string; readonly lap?: BarrierLap; readonly after: Set<string> };
  const tasks = new Map<string, Task>(pieces.map((s) => [s.piece.id, { key: s.piece.id, pieceId: s.piece.id, after: new Set<string>() }]));
  const pieceOfElement = new Map<string, string[]>();
  for (const s of pieces) pieceOfElement.set(s.piece.elementId, [...(pieceOfElement.get(s.piece.elementId) ?? []), s.piece.id]);
  const lapped = new Set(laps.flatMap((l) => [`${l.over}\n${l.under}`, `${l.under}\n${l.over}`]));
  for (const l of laps) {
    if (!byId.has(l.over) || !byId.has(l.under)) continue;
    if (l.foldedBack) tasks.set(l.id, { key: l.id, pieceId: l.over, lap: l, after: new Set([l.over, l.under]) });
    else tasks.get(l.over)?.after.add(l.under);
  }
  const wait = (later: string, first: string) => {
    // A lap between the two says it better than where they are drawn.
    if (later !== first && !lapped.has(`${later}\n${first}`)) tasks.get(later)?.after.add(first);
  };
  const byPlace = (piece: PieceShape, on: PieceShape) => {
    const first = firstByPlace(piece, on);
    if (first === -1) wait(piece.piece.id, on.piece.id);
    else if (first === 1) wait(on.piece.id, piece.piece.id);
  };
  for (const s of pieces) {
    for (const id of s.piece.substrateId === undefined ? [] : (pieceOfElement.get(s.piece.substrateId) ?? [])) {
      const on = byId.get(id);
      if (on?.piece.layer !== undefined && on.weatherKnown) byPlace(s, on);
      else wait(s.piece.id, id);
    }
  }
  for (const ids of pieceOfElement.values()) {
    const layers = ids.flatMap((id) => { const s = byId.get(id); return s?.piece.layer !== undefined && s.weatherKnown ? [s] : []; });
    layers.forEach((s, i) => layers.slice(i + 1).forEach((on) => byPlace(s, on)));
  }
  const height = (t: Task) => byId.get(t.pieceId)?.box?.min.z ?? 0;
  const done = new Set<string>();
  const steps: InstallStep[] = [];
  const left = new Set(tasks.values());
  while (left.size > 0) {
    const ready = [...left].filter((t) => [...t.after].every((k) => done.has(k) || !tasks.has(k)));
    // Everything that can go in now, a flap first, then from the bottom up as a wall is built.
    const next = ready.sort((a, b) => Number(b.lap !== undefined) - Number(a.lap !== undefined) || height(a) - height(b) || (a.key < b.key ? -1 : 1))[0];
    if (!next) break;
    left.delete(next);
    done.add(next.key);
    steps.push({
      step: steps.length + 1, action: next.lap ? "close_lap" : "install", pieceId: next.pieceId, ...(next.lap ? { lapId: next.lap.id } : {}),
      text: next.lap ? `Lay ${label(next.pieceId)} down over ${label(next.lap.under)}` : `Install ${label(next.pieceId)}`,
    });
  }
  // Only the pieces going round, not everything that waits for them.
  const waiting = [...left];
  for (let shrank = true; shrank;) {
    shrank = false;
    for (const t of [...waiting]) {
      if (waiting.some((o) => o.after.has(t.key))) continue;
      waiting.splice(waiting.indexOf(t), 1);
      shrank = true;
    }
  }
  const [first] = waiting;
  if (first) {
    const names = waiting.slice(0, 5).map((t) => label(t.pieceId)).join(", ");
    findings.push({
      rule: "barrier-install-loop", severity: "warning", recordId: first.pieceId, elementIds: elementsOf(...waiting.map((t) => byId.get(t.pieceId))), at: centreOf(byId.get(first.pieceId)),
      message: `These pieces can't go in in any order, each waits for the next: ${names}`, hint: "mark the lap that is closed last as foldedBack (a sheet left loose at a head), or move a piece out from behind a layer it is stated to lap",
    });
  }
  return steps;
}

const solved = new WeakMap<ModelState["elements"], BarrierSolution>();
const EMPTY: BarrierSolution = { pieces: [], byId: new Map(), laps: [], ends: [], edges: [], order: [], findings: [], notChecked: [] };

/** The model's barrier pieces, solved once for each state of it. A model with none costs one indexed read. */
export function barriersOf(model: ModelState): BarrierSolution {
  const hit = solved.get(model.elements);
  if (hit) return hit;
  const { pieces, laps, ends } = readBarriers(model.elements);
  const answer = pieces.length + laps.length + ends.length === 0 ? EMPTY : solve(model);
  solved.set(model.elements, answer);
  return answer;
}

const meanOf = (points: readonly P3[]): P3 => {
  const sum = points.reduce((t, p) => p3(t.x + p.x, t.y + p.y, t.z + p.z), p3(0, 0, 0));
  return p3(sum.x / points.length, sum.y / points.length, sum.z / points.length);
};

/** Each location where a body goes through a piece: it stands on both sides of one of its panels, and its middle line meets the sheet inside its outline. */
function* crossings(piece: PieceShape, bodies: readonly Convex[]) {
  for (const panel of piece.panels) {
    const { normal: n, centre: c } = panel;
    const depth = (p: P3) => (p.x - c.x) * n.x + (p.y - c.y) * n.y + (p.z - c.z) * n.z;
    const clear = panel.thicknessMm / 2 + CONTACT_MM;
    for (const body of bodies) {
      const { points } = body;
      const front = points.filter((p) => depth(p) > clear), back = points.filter((p) => depth(p) < -clear);
      if (front.length === 0 || back.length === 0) continue;
      const a = meanOf(front), b = meanOf(back);
      const t = depth(a) / (depth(a) - depth(b));
      const at = p3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
      const within = panel.solid.normals.every((m) => {
        const along = (p: P3) => p.x * m.x + p.y * m.y + p.z * m.z;
        const spread = panel.solid.points.map(along);
        return along(at) >= Math.min(...spread) - CONTACT_MM && along(at) <= Math.max(...spread) + CONTACT_MM;
      });
      if (within) yield { at, body, panel: panel.solid };
    }
  }
}

/** What a piece controls that no stated neighbour carries on round what passes through it: a boot, a collar or a bead has to touch both. */
function openRound(solution: BarrierSolution, piece: PieceShape, through: Convex, panel: Convex): readonly string[] {
  const neighbours = [
    ...solution.laps.flatMap((l) => (l.over === piece ? [l.under] : l.under === piece ? [l.over] : [])),
    ...solution.ends.flatMap((e) => (e.piece === piece.piece.id && e.to !== undefined ? (solution.byId.get(e.to) ?? []) : e.to === piece.piece.id ? (solution.byId.get(e.piece) ?? []) : [])),
  ].filter((n) => n.bodies.some((seal) => distance(seal, through) <= CONTACT_MM && distance(seal, panel) <= CONTACT_MM));
  return ["water", "air", "vapor"].filter((what) => controls(piece, what) && !neighbours.some((n) => controls(n, what)));
}

/** Kinds that go through walls and roofs. */
export const PASSING_KINDS = ["run_segment", "column", "beam", "part"] as const;

/** Whether an element could be going through a piece: not the piece, not what it is put on, and not a barrier piece itself. */
export function mayPassThrough(solution: BarrierSolution, piece: PieceShape, el: BimElement): boolean {
  return (PASSING_KINDS as readonly string[]).includes(el.kind) && el.id !== piece.piece.elementId && el.id !== piece.piece.substrateId && !solution.pieces.some((p) => p.piece.elementId === el.id);
}

/** Check each local penetration against its own seal. Both lint and the script use the same crossing locations. */
export function penetrationFindings(model: ModelState, solution: BarrierSolution, piece: PieceShape, el: BimElement, bodies: readonly Convex[]): BarrierFinding[] {
  if (!piece.element) return [];
  const gaps = new Map<string, BarrierFinding>();
  for (const { at, body, panel } of crossings(piece, bodies)) {
    const open = openRound(solution, piece, body, panel);
    if (open.length === 0) continue;
    // Adjacent sheet panels can meet on the same crossing. Keep separate
    // openings on a single part independently reportable and reviewable.
    const subject = `crossing:${[at.x, at.y, at.z].map((mm) => Math.round(mm * 1000)).join(",")}:${open.join(",")}`;
    gaps.set(subject, {
      rule: "barrier-gap", severity: "error", recordId: piece.piece.id, elementIds: [...elementsOf(piece), el.id], at, subject,
      message: `${elementName(model.elements, el)} goes through ${piece.label}, and nothing stated carries the ${open.join(" and ")} control round it`,
      hint: "add the boot, collar or sealant that touches both, make it a barrier piece and state its lap or end",
    });
  }
  return [...gaps.values()];
}
