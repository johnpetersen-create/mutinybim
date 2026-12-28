// SPDX-License-Identifier: Apache-2.0
import type { BimElement, UnitSystem } from "@permitzip/bim-kernel";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { roofFramingOf } from "../wood-roof/roof-framing-from-model";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";
import { floorPieceCuts, roofPieceCuts, wallPieceCuts, type PieceCuts } from "./piece-cuts";

type Elements = Readonly<Record<string, BimElement>>;
export interface SetPiece { readonly key: string; readonly role: string; readonly size: string; readonly assembly?: string; readonly ply?: number; readonly openingId?: string; readonly cuts: PieceCuts }
export interface SetPieces { readonly pieces: readonly SetPiece[]; readonly complete: boolean; readonly stale: boolean; readonly duplicateOf: string | null; readonly trusses: readonly { readonly mark: string; readonly partId: string; readonly supplier: string | null; readonly spanMm: number; readonly plies: number }[]; readonly dependsOn: readonly string[] }

const cache = new WeakMap<Elements, Map<string, SetPieces | null>>();
/** Every stick of a wall, floor or roof framing set with its cuts, as the framing is now. Null for anything else. */
export function setPiecesOf(elements: Elements, id: string, units: UnitSystem = "imperial"): SetPieces | null {
  let by = cache.get(elements);
  if (!by) cache.set(elements, (by = new Map<string, SetPieces | null>()));
  const key = `${id}|${units}`;
  if (!by.has(key)) by.set(key, read(elements, id, units));
  return by.get(key) ?? null;
}

interface Named { readonly key: string; readonly role: string; readonly size: string; readonly assembly?: string; readonly ply?: number; readonly openingId?: string }
const piece = (m: Named, cuts: PieceCuts): SetPiece => ({ key: m.key, role: m.role, size: m.size, cuts, ...(m.assembly ? { assembly: m.assembly } : {}), ...(m.ply ? { ply: m.ply } : {}), ...(m.openingId ? { openingId: m.openingId } : {}) });

function read(elements: Elements, id: string, units: UnitSystem): SetPieces | null {
  const el = elements[id];
  if (!el) return null;
  if (isWallFraming(el)) { const r = wallFramingOf(elements, el, units); return r && { ...r, trusses: [], pieces: r.duplicateOf ? [] : r.members.map((m) => piece(m, wallPieceCuts(m))) }; }
  if (isFloorFraming(el)) { const r = floorFramingOf(elements, el, units); return r && { ...r, trusses: [], pieces: r.duplicateOf ? [] : r.members.map((m) => piece(m, floorPieceCuts(m))) }; }
  if (!isRoofFraming(el)) return null;
  const r = roofFramingOf(elements, el, units);
  if (!r) return null;
  const ctx = { members: new Map(r.members.map((m) => [m.key, m])), planes: (r.deck ?? []).map((d) => d.facet) };
  return { ...r, trusses: r.trusses.map((t) => ({ mark: t.mark, partId: t.partId, supplier: t.supplier ?? null, spanMm: t.spanMm, plies: t.plies })), pieces: r.duplicateOf ? [] : r.members.map((m) => piece(m, roofPieceCuts(m, ctx))) };
}

/** The square-ended length to buy for a member: its slope and angled ends take more than its own length. */
export function stickLengths(elements: Elements, id: string, units: UnitSystem = "imperial"): ReadonlyMap<string, number> {
  return new Map((setPiecesOf(elements, id, units)?.pieces ?? []).map((p) => [p.key, p.cuts.stickMm]));
}
