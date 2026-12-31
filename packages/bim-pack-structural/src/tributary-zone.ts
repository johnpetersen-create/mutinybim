import { elementsOfKind } from "@permitzip/bim-kernel";
import type { DerivedZoneRegion, DerivedZoneRuleDef, ZonePurposeDef } from "@permitzip/bim-kernel/spaces";
import type { BimElement, ModelState } from "@permitzip/bim-kernel/types";
import { frameElementsOf, frameOf, type Frame, type FrameBeam, type FrameDeck } from "./frame";
import { extendChain, momentsOf, type StructureModel, type SupportChain } from "./support-chain";
import { carriesDeck, tributaryStrips, type TributaryStrip } from "./tributary";

/**
 * Tributary areas as derived zones: a beam's strip of each deck it carries,
 * computed on read from the deck's span direction and the neighbouring
 * beams, never stored. Accepting one as a zone stores only
 * `{ kind: "derived", hostId: <beam>, rule: "struct.tributary" }`.
 */

export const TRIBUTARY_RULE_ID = "struct.tributary";
export const TRIBUTARY_PURPOSE: ZonePurposeDef = { id: "struct.tributary", label: "Tributary area" };

interface DeckStripPair {
  readonly compatible: ReadonlyMap<string, TributaryStrip>;
  readonly all: ReadonlyMap<string, TributaryStrip>;
  readonly conflicting: ReadonlySet<string>;
  readonly hasFilteredCandidates: boolean;
}

const EMPTY_CONFLICTS: ReadonlySet<string> = new Set();

function sameTributaryStrip(a: TributaryStrip | null, b: TributaryStrip | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (Math.abs(a.area - b.area) > 1e-6 || a.outline.length !== b.outline.length) return false;
  return a.outline.every((p, i) => {
    const q = b.outline[i];
    return q !== undefined && Math.abs(p.x - q.x) <= 0.5 && Math.abs(p.y - q.y) <= 0.5;
  });
}

const byFrame = new WeakMap<Frame, Map<string, DeckStripPair>>();

function deckStripPair(frame: Frame, deck: FrameDeck): DeckStripPair {
  let perDeck = byFrame.get(frame);
  if (!perDeck) {
    perDeck = new Map();
    byFrame.set(frame, perDeck);
  }
  const hit = perDeck.get(deck.id);
  if (hit) return hit;
  const elements = frameElementsOf(frame);
  const candidates = frame.beamsByLevel.get(deck.levelId) ?? [];
  if (!elements) {
    const all = tributaryStrips(deck, candidates);
    const pair: DeckStripPair = { compatible: all, all, conflicting: EMPTY_CONFLICTS, hasFilteredCandidates: false };
    perDeck.set(deck.id, pair);
    return pair;
  }
  const model: StructureModel = { elements };
  const deckChain = extendChain(model, deck.id);
  if (!deckChain) {
    const all = tributaryStrips(deck, candidates);
    const pair: DeckStripPair = { compatible: new Map(), all, conflicting: EMPTY_CONFLICTS, hasFilteredCandidates: candidates.length > 0 };
    perDeck.set(deck.id, pair);
    return pair;
  }
  const carryingCandidates = candidates.filter((b) => carriesDeck(deck, b));
  const compatibleEntries: { readonly beam: FrameBeam; readonly chain: SupportChain }[] = [];
  let hasFilteredCandidates = false;
  for (const beam of carryingCandidates) {
    const ch = extendChain(model, beam.id, deckChain);
    if (!ch) {
      hasFilteredCandidates = true;
      continue;
    }
    compatibleEntries.push({ beam, chain: ch });
  }
  const firstKey = compatibleEntries[0]?.chain.key;
  if (compatibleEntries.some((e) => e.chain.key !== firstKey)) hasFilteredCandidates = true;

  if (!hasFilteredCandidates) {
    const compBeams = compatibleEntries.map((e) => e.beam);
    const strips = tributaryStrips(deck, compBeams);
    const all = compBeams.length === carryingCandidates.length ? strips : tributaryStrips(deck, carryingCandidates);
    const pair: DeckStripPair = { compatible: strips, all, conflicting: EMPTY_CONFLICTS, hasFilteredCandidates: false };
    perDeck.set(deck.id, pair);
    return pair;
  }

  const moments = momentsOf(model, deckChain, compatibleEntries.map((e) => e.chain));
  const subsetMemo = new Map<string, Map<string, TributaryStrip>>();
  const firstStrip = new Map<string, TributaryStrip | null>();
  const conflicting = new Set<string>();

  for (const moment of moments) {
    const activeInMoment = compatibleEntries.filter((e) => moment.stands(e.chain));
    if (activeInMoment.length === 0) continue;
    const momentGroups = [...new Set(activeInMoment.map((e) => e.chain.group).filter(Boolean))];
    if (momentGroups.length > 1) {
      // An ungrouped deck cannot simultaneously transfer into multiple distinct separation groups in the same phase without doubling load.
      for (const { beam } of activeInMoment) conflicting.add(beam.id);
      continue;
    }
    const groups = momentGroups.length > 0 ? momentGroups : [""];
    for (const g of groups) {
      const subset = activeInMoment.filter((e) => !e.chain.group || !g || e.chain.group === g);
      if (subset.length === 0) continue;
      const cacheKey = subset.map((e) => e.beam.id).join("\0");
      let strips = subsetMemo.get(cacheKey);
      if (!strips) {
        strips = tributaryStrips(deck, subset.map((e) => e.beam));
        subsetMemo.set(cacheKey, strips);
      }
      for (const { beam } of subset) {
        const strip = strips.get(beam.id) ?? null;
        if (!firstStrip.has(beam.id)) {
          firstStrip.set(beam.id, strip);
        } else if (!sameTributaryStrip(firstStrip.get(beam.id) ?? null, strip)) {
          conflicting.add(beam.id);
        }
      }
    }
  }

  const compatible = new Map<string, TributaryStrip>();
  for (const [beamId, strip] of firstStrip) {
    if (strip && !conflicting.has(beamId)) compatible.set(beamId, strip);
  }
  const all = tributaryStrips(deck, candidates);
  const pair: DeckStripPair = { compatible, all, conflicting, hasFilteredCandidates };
  perDeck.set(deck.id, pair);
  return pair;
}

/** Every carrying beam's strip on a deck, computed once per frame read. */
export function deckStrips(frame: Frame, deck: FrameDeck): ReadonlyMap<string, TributaryStrip> {
  return deckStripPair(frame, deck).compatible;
}

/** Beams on `deck` whose tributary strip changes across coexisting phases/groups or coincides with another active carrier beam. */
export function deckConflictingBeams(frame: Frame, deck: FrameDeck): ReadonlySet<string> {
  return deckStripPair(frame, deck).conflicting;
}

/** A beam's strips, one per deck it carries (usually one; a beam under two decks has two). */
export function beamStrips(frame: Frame, beam: Pick<FrameBeam, "id" | "levelId">): TributaryStrip[] {
  const out: TributaryStrip[] = [];
  for (const deck of frame.decksByLevel.get(beam.levelId) ?? []) {
    const s = deckStrips(frame, deck).get(beam.id);
    if (s) out.push(s);
  }
  return out;
}

function beamOf(frame: Frame, host: BimElement): FrameBeam | null {
  if (host.kind !== "beam") return null;
  const b = frame.byId.get(host.id);
  return b && "sectionName" in b && "startZMm" in b ? b : null;
}

function derive(model: ModelState, host: BimElement): DerivedZoneRegion[] {
  const frame = frameOf(model);
  const beam = beamOf(frame, host);
  if (!beam) return [];
  const z = Math.max(beam.startZMm, beam.endZMm);
  return beamStrips(frame, beam).map((s) => {
    const xs = s.outline.map((v) => v.x);
    const ys = s.outline.map((v) => v.y);
    return {
      hostId: host.id,
      rule: TRIBUTARY_RULE_ID,
      clearanceId: s.deckId,
      name: `Tributary area of ${beam.label}`,
      cite: null,
      levelId: beam.levelId,
      outline: s.outline,
      centre: { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 },
      bottomMm: z,
      topMm: z,
      floorMm: z,
    };
  });
}

const typeRecord = (elements: ModelState["elements"], el: BimElement | undefined): BimElement | undefined =>
  el && "typeId" in el && el.typeId !== undefined ? elements[el.typeId] : undefined;

/**
 * What a beam's strips depend on besides the beam itself: its level, its type,
 * phase organization, every deck on that level (and its type), and the
 * adjacent neighbour beams (both compatible and geometry-only, plus their
 * types) on each deck. A moved neighbour, a new beam between, a turned deck,
 * or a phase/separation-group change on the beam, deck, or neighbour changes
 * one of these records, so the strip is recomputed; anything else reuses it.
 */
function dependsOn(model: ModelState, host: BimElement): readonly unknown[] {
  const frame = frameOf(model);
  const beam = beamOf(frame, host);
  if (!beam) return [model.elements[host.id], typeRecord(model.elements, host)];
  const deps: unknown[] = [model.elements[beam.levelId], typeRecord(model.elements, host), ...elementsOfKind(model.elements, "organization")];
  for (const deck of frame.decksByLevel.get(beam.levelId) ?? []) {
    const deckEl = model.elements[deck.id];
    const { compatible, all, conflicting, hasFilteredCandidates } = deckStripPair(frame, deck);
    const s = compatible.get(beam.id);
    const allS = all.get(beam.id);
    deps.push(deckEl, typeRecord(model.elements, deckEl), s !== undefined, conflicting.has(beam.id));
    if (hasFilteredCandidates) {
      for (const candidate of frame.beamsByLevel.get(deck.levelId) ?? []) {
        const el = model.elements[candidate.id];
        deps.push(el, typeRecord(model.elements, el));
      }
      continue;
    }
    for (const id of s?.neighbourIds ?? []) {
      const el = model.elements[id];
      deps.push(el, typeRecord(model.elements, el));
    }
    if (allS && allS !== s) {
      const seen = s && s.neighbourIds.length > 0 ? new Set(s.neighbourIds) : null;
      for (const id of allS.neighbourIds) {
        if (seen?.has(id)) continue;
        const el = model.elements[id];
        deps.push(el, typeRecord(model.elements, el));
      }
    }
  }
  return deps;
}

export const TRIBUTARY_RULE: DerivedZoneRuleDef = {
  id: TRIBUTARY_RULE_ID,
  label: "Tributary area",
  ifcPredefinedType: "USERDEFINED",
  derive,
  dependsOn,
};
