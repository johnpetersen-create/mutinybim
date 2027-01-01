// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, levelOf, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { doorLandingOf } from "./door-clearance-rule";
import { layoutBodiesClash, readRoomLayout, validLayoutSize, type LayoutBody, type LayoutClashKind, type LayoutPiece, type RoomLayoutReader } from "./room-layout";

/**
 * Places for stated items in one room (#262). Tries places at a set step, keeps the ones `checkRoomLayout` calls clear,
 * and looks for one place for each piece that leaves every stated clear zone open.
 *
 * It gives the first arrangement it finds, not a best one. Finding none means none of the places tried work, not that
 * none exists. Sizes, counts and clear zones are the caller's, and it checks no code.
 */

export interface LayoutItem {
  /** Names its pieces: "desk" gives desk-1, desk-2. */
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly baseMm: number;
  /** `wall`: its back on a wall, facing the room. `open`: anywhere on the floor, nearest the middle first. */
  readonly place: "wall" | "open";
  /** Floor kept free of bodies in front of it and on each side, mm. */
  readonly clearFrontMm: number;
  readonly clearSideMm: number;
}

export interface LayoutProposalQuery {
  readonly spaceId: string;
  /** Names the layout. Its pieces' ids start with it, so a second run finds them. */
  readonly name: string;
  readonly items: readonly LayoutItem[];
  /** Between the places tried, mm. */
  readonly stepMm: number;
  readonly also?: readonly string[];
  readonly setAside?: readonly string[];
  readonly approachMm?: number;
  readonly touchMm?: number;
}

export interface ProposedPiece {
  readonly id: string;
  readonly item: string;
  readonly at: Vec2;
  /** Its front is +Y at 0. */
  readonly rotationDeg: number;
  readonly footprint: readonly Vec2[];
  /** The floor it needs, its own included. */
  readonly clearZone: readonly Vec2[];
  /** `kept`: it is in the model already and stays where it stands. */
  readonly state: "new" | "kept";
}

export interface LayoutItemSearch {
  readonly item: string;
  readonly wanted: number;
  /** In the model already, by an earlier run of this layout. */
  readonly kept: number;
  readonly tried: number;
  /** Places tried where one piece fits by itself. */
  readonly fits: number;
  /** What the other places ran into, most often first. A place that ran into two things counts under each. */
  readonly against: readonly { readonly what: LayoutClashKind | "unread"; readonly places: number }[];
}

export interface LayoutProposal {
  readonly spaceId: string;
  readonly number: string;
  readonly name: string;
  /**
   * `found`: a place for every piece. `none_found`: no arrangement among the places tried. `stopped`: the search reached
   * its limit first. `kept_piece_problem`: a piece of an earlier run no longer fits, so nothing was searched.
   */
  readonly status: "found" | "none_found" | "stopped" | "kept_piece_problem";
  readonly pieces: readonly ProposedPiece[];
  readonly items: readonly LayoutItemSearch[];
  /** Pieces of an earlier run that don't match their item or no longer fit, with why. */
  readonly problems: readonly { readonly id: string; readonly why: string }[];
  readonly stepMm: number;
}

type Refused = { readonly refused: string };
const MOST_PLACES = 20_000;
const MOST_PIECES = 60;
/** Pairs compared before the search gives up. */
const MOST_COMPARED = 2_000_000;
/** A clear zone is floor a person uses, so it reaches as high as a door's clear path does. */
const CLEAR_TOP_MM = 2000;
const SAME_MM = 1;

interface Spot { readonly at: Vec2; readonly rotationDeg: number; readonly body: LayoutBody; readonly zone: LayoutBody }

function turned(at: Vec2, rotationDeg: number, p: Vec2): Vec2 {
  const a = (rotationDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: at.x + p.x * c - p.y * s, y: at.y + p.x * s + p.y * c };
}

/** The item's floor with its clear front and sides. */
function zoneOf(item: LayoutItem, id: string, at: Vec2, rotationDeg: number): LayoutBody {
  const x = item.widthMm / 2 + item.clearSideMm, back = -item.depthMm / 2, front = item.depthMm / 2 + item.clearFrontMm;
  const footprint = [{ x: -x, y: back }, { x, y: back }, { x, y: front }, { x: -x, y: front }].map((p) => turned(at, rotationDeg, p));
  return { id, label: item.label, placed: false, footprint, core: footprint, bottom: 0, top: CLEAR_TOP_MM };
}

const middleOf = (rings: readonly (readonly Vec2[])[]): Vec2 => {
  const xs = rings.flat().map((p) => p.x), ys = rings.flat().map((p) => p.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
};

/** Both ends and every step between, so a piece can sit tight in either corner. */
function* along(from: number, to: number, step: number): Generator<number> {
  if (to < from - SAME_MM) return;
  for (let v = from; v < to - SAME_MM; v += step) yield v;
  yield Math.max(from, to);
}

function placesOf(reader: RoomLayoutReader, item: LayoutItem, stepMm: number): { at: Vec2; rotationDeg: number }[] | null {
  const { outlines } = reader.room;
  const out: { at: Vec2; rotationDeg: number }[] = [];
  if (item.place === "wall") {
    for (const ring of outlines) {
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length] ?? a;
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < item.widthMm) continue;
        const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
        // The rings run counter-clockwise, so the room is on the left.
        const rotationDeg = (Math.atan2(u.y, u.x) * 180) / Math.PI;
        for (const s of along(item.widthMm / 2, length - item.widthMm / 2, stepMm)) {
          out.push({ at: { x: a.x + u.x * s - (u.y * item.depthMm) / 2, y: a.y + u.y * s + (u.x * item.depthMm) / 2 }, rotationDeg });
          if (out.length > MOST_PLACES) return null;
        }
      }
    }
    return out;
  }
  const xs = outlines.flat().map((p) => p.x), ys = outlines.flat().map((p) => p.y), middle = middleOf(outlines);
  const xMin = Math.min(...xs), xMax = Math.max(...xs), yMin = Math.min(...ys), yMax = Math.max(...ys);
  const turns = item.clearFrontMm > 0 ? [0, 90, 180, 270] : [0, 90];
  for (const rotationDeg of turns) {
    const [w, d] = rotationDeg % 180 === 0 ? [item.widthMm, item.depthMm] : [item.depthMm, item.widthMm];
    if (yMax - d / 2 < yMin + d / 2 - SAME_MM) continue;
    for (const x of along(xMin + w / 2, xMax - w / 2, stepMm)) {
      for (const y of along(yMin + d / 2, yMax - d / 2, stepMm)) {
        if (out.length >= MOST_PLACES) return null;
        out.push({ at: { x, y }, rotationDeg });
      }
    }
  }
  const far = (p: Vec2): number => Math.hypot(p.x - middle.x, p.y - middle.y);
  return out.sort((a, b) => far(a.at) - far(b.at) || a.rotationDeg - b.rotationDeg || a.at.x - b.at.x || a.at.y - b.at.y);
}

/** Two pieces can stand together when their bodies are apart and neither stands in the floor the other needs. Two clear zones may overlap. */
const together = (a: Spot, b: Spot, touchMm?: number): boolean =>
  !layoutBodiesClash(a.body, b.body, touchMm) && !layoutBodiesClash(a.zone, b.body, touchMm) && !layoutBodiesClash(b.zone, a.body, touchMm);

function wrong(query: LayoutProposalQuery): string | null {
  if (typeof query.name !== "string" || !/^[\w.-]+$/.test(query.name)) return "Give the layout a name of letters, digits, dots, dashes or underscores.";
  if (!(query.stepMm >= 25 && query.stepMm <= 2000)) return "The step between places must be from 25 mm to 2000 mm (about 1 in to 6 ft).";
  if (query.items.length === 0) return "Give at least one item.";
  if (new Set(query.items.map((i) => i.key)).size !== query.items.length) return "Two items have the same key. Give each its own, or raise its count.";
  for (const i of query.items) {
    if (typeof i.key !== "string" || !/^[\w.-]+$/.test(i.key)) return `"${i.key}" isn't a usable item key. Use letters, digits, dots, dashes or underscores.`;
    if (!Number.isInteger(i.count) || i.count < 1) return `${i.label}: count must be a whole number, 1 or more.`;
    if (!validLayoutSize(i)) return `${i.label}: give a width and depth over 100 mm (about 4 in), a height above 0 and a base at or above the floor.`;
    if (![i.clearFrontMm, i.clearSideMm].every((v) => Number.isFinite(v) && v >= 0)) return `${i.label}: a clear distance can't be negative.`;
    if (i.place !== "wall" && i.place !== "open") return `${i.label}: place is "wall" or "open".`;
  }
  if (query.items.reduce((sum, i) => sum + i.count, 0) > MOST_PIECES) return `A layout takes at most ${MOST_PIECES} pieces.`;
  return null;
}

/** Pieces of an earlier run of this layout, still in the model. */
function keptPieces(model: ModelState, query: LayoutProposalQuery, reader: RoomLayoutReader): { spots: { item: string; spot: Spot }[]; problems: { id: string; why: string }[] } {
  const spots: { item: string; spot: Spot }[] = [], problems: { id: string; why: string }[] = [];
  for (const item of query.items) {
    for (let n = 1; n <= item.count; n++) {
      const id = `${query.name}-${item.key}-${n}`, el = model.elements[id];
      if (!el || !isLiveElement(el)) continue;
      const body = reader.standing.find((s) => s.id === id);
      if (el.kind !== "component" || levelOf(model.elements, el)?.id !== reader.room.levelId || !body) {
        problems.push({ id, why: "it isn't furniture or casework standing in this room any more" });
        continue;
      }
      const same = Math.abs(el.size.x - item.widthMm) <= SAME_MM && Math.abs(el.size.y - item.depthMm) <= SAME_MM && Math.abs(body.top - body.bottom - item.heightMm) <= SAME_MM && Math.abs(body.bottom - item.baseMm) <= SAME_MM;
      if (!same) problems.push({ id, why: "its size or height off the floor differs from its item" });
      const rotationDeg = el.rotationDeg ?? 0;
      spots.push({ item: item.key, spot: { at: el.position, rotationDeg, body, zone: zoneOf(item, id, el.position, rotationDeg) } });
    }
  }
  return { spots, problems };
}

export function proposeRoomLayout(model: ModelState, query: LayoutProposalQuery): LayoutProposal | Refused {
  const problem = wrong(query);
  if (problem) return { refused: problem };
  // Keep furniture out of the side strips flagged by the default landing check too.
  const reader = readRoomLayout(model, { ...query, jambSetbackMm: doorLandingOf({}, model.elements).allowanceMm });
  if ("refused" in reader) return reader;
  const { room, standing, examine } = reader;
  const kept = keptPieces(model, query, reader);
  const problems = [...kept.problems];
  const done = (status: LayoutProposal["status"], pieces: readonly ProposedPiece[], items: readonly LayoutItemSearch[]): LayoutProposal =>
    ({ spaceId: room.spaceId, number: room.number, name: room.name, status, pieces, items, problems, stepMm: query.stepMm });
  const shown = (item: string, spot: Spot, state: ProposedPiece["state"]): ProposedPiece =>
    ({ id: spot.body.id, item, at: spot.at, rotationDeg: spot.rotationDeg, footprint: spot.body.footprint, clearZone: spot.zone.footprint, state });

  // A zone may cross a door's own clear path or another zone: all of them are open floor. Bodies and walls may not stand in it.
  const zoneBlocks = (kind: LayoutClashKind): boolean => kind === "outside_room" || kind === "body" || kind === "piece";
  const keptIds = new Set(kept.spots.map((k) => k.spot.body.id));
  for (const { spot } of kept.spots) {
    const own = examine([spot.body], standing), open = examine([spot.zone], standing.filter((s) => s.id !== spot.body.id));
    if ("refused" in own) return own;
    if ("refused" in open) return open;
    const body = own.pieces[0], zone = open.pieces[0];
    // Its own body is read as a body of the level when it is left out of the pieces.
    const inZone = (zone?.clashes ?? []).filter((c) => zoneBlocks(c.kind) && c.with !== spot.body.id);
    const uncertain = new Set([...own.unread, ...open.unread, ...(body?.unsure ?? []), ...(zone?.unsure ?? [])]);
    if (body?.status === "clash") problems.push({ id: spot.body.id, why: `it runs into ${body.clashes.map((c) => c.label).join(", ")}` });
    else if (inZone.length) problems.push({ id: spot.body.id, why: `its clear floor has ${inZone.map((c) => c.label).join(", ")} in it` });
    else if (uncertain.size) problems.push({ id: spot.body.id, why: `its body or clear floor could not be checked against ${[...uncertain].join(", ")}` });
  }
  if (problems.length) return done("kept_piece_problem", kept.spots.map((k) => shown(k.item, k.spot, "kept")), []);

  const items: LayoutItemSearch[] = [];
  const wanted: { readonly item: LayoutItem; readonly id: string; readonly spots: readonly Spot[] }[] = [];
  for (const item of query.items) {
    const ids = Array.from({ length: item.count }, (_, i) => `${query.name}-${item.key}-${i + 1}`).filter((id) => !keptIds.has(id));
    const against = new Map<LayoutClashKind | "unread", number>();
    const spots: Spot[] = [];
    let tried = 0;
    const [first] = ids;
    if (first !== undefined) {
      const places = placesOf(reader, item, query.stepMm);
      if (!places) return { refused: `${item.label}: more than ${MOST_PLACES} places to try at this step. Use a larger step.` };
      for (const place of places) {
        const piece: LayoutPiece = { id: first, label: item.label, widthMm: item.widthMm, depthMm: item.depthMm, heightMm: item.heightMm, baseMm: item.baseMm, ...place };
        const body = reader.bodyOf(piece);
        if ("refused" in body) return body;
        const zone = zoneOf(item, first, place.at, place.rotationDeg);
        // bodyOf checked that this id isn't in the model. Only the standing pieces can block either footprint.
        const got = examine([body], standing), open = examine([zone], standing);
        tried++;
        // A place that can't be compared with the room is passed over. The others still can be.
        if ("refused" in got || "refused" in open) {
          against.set("unread", (against.get("unread") ?? 0) + 1);
          continue;
        }
        const own = got.pieces[0], floor = open.pieces[0];
        const kinds = new Set<LayoutClashKind | "unread">([...(own?.clashes ?? []).map((c) => c.kind), ...(floor?.clashes ?? []).map((c) => c.kind).filter(zoneBlocks)]);
        if (kinds.size === 0 && (own?.status !== "clear" || (floor?.unsure.length ?? 0) + open.unread.length > 0)) kinds.add("unread");
        if (kinds.size) for (const k of kinds) against.set(k, (against.get(k) ?? 0) + 1);
        else {
          const spot: Spot = { ...place, body, zone };
          // A kept piece's clear floor stays open too.
          if (kept.spots.every((k) => together(k.spot, spot, query.touchMm))) spots.push(spot);
          else against.set("piece", (against.get("piece") ?? 0) + 1);
        }
      }
    }
    items.push({ item: item.key, wanted: item.count, kept: item.count - ids.length, tried, fits: spots.length, against: [...against].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1)).map(([what, count]) => ({ what, places: count })) });
    wanted.push(...ids.map((id) => ({ item, id, spots })));
  }

  // One place for each piece, in the order given. Equal pieces take places in rising order, so no arrangement is tried twice.
  const chosen: number[] = [];
  let compared = 0;
  const spotAt = (k: number): Spot | undefined => wanted[k]?.spots[chosen[k] ?? -1];
  let next = 0;
  while (chosen.length < wanted.length) {
    const piece = wanted[chosen.length];
    if (!piece) break;
    let placed = false;
    for (; next < piece.spots.length; next++) {
      const spot = piece.spots[next];
      if (!spot) break;
      compared += chosen.length + 1;
      if (chosen.every((_, k) => { const other = spotAt(k); return !other || together(other, spot, query.touchMm); })) { placed = true; break; }
      if (compared > MOST_COMPARED) return done("stopped", [], items);
    }
    if (placed) {
      chosen.push(next);
      next = wanted[chosen.length]?.item === piece.item ? next + 1 : 0;
      continue;
    }
    const back = chosen.pop();
    if (back === undefined) return done("none_found", [], items);
    next = back + 1;
  }
  const pieces = wanted.flatMap(({ item, id }, k): ProposedPiece[] => {
    const spot = spotAt(k);
    return spot ? [{ ...shown(item.key, spot, "new"), id }] : [];
  });
  return done("found", [...kept.spots.map((k) => shown(k.item, k.spot, "kept")), ...pieces], items);
}
