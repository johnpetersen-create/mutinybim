import { draftElements, freezeElements } from "../store";
import { carryOrganization, organizationOf } from "../organization/model";
import type { BimElement } from "../types";
import { quantityDeltasBetween, type QuantityDeltaEvidence, type QuantityDeltaOptions } from "./delta";
import { carryHostedIndex, hostIdOf } from "./hosted";
import { carryReaders, warmReaders } from "./readers";

/**
 * Quantity change between two revisions (or Main and a branch) from sparse
 * history reads (round 8b, lane O). Never a full diff.
 *
 * With the head in memory (`headNow`), only the ids changed in the range and
 * after it are read: every other record is the same at both ends as in the
 * head. So each end is the head with those records put back, and an element
 * whose own record never changed is still re-measured when what it reads did
 * (a type's instances, a space made from rooms).
 *
 * Without it, the changed ids are read, then what they name (host, type).
 * That keeps a host's measure exact, since every element it held is changed
 * in the range, changed after it (`laterChanged`) or held now (`hostedNow`),
 * but it can't find the unchanged elements that read a changed one.
 */

type Elements = Readonly<Record<string, BimElement>>;
type Sparse = Readonly<Record<string, BimElement | null>>;

/** Reads the given ids at one end of the range (B's `state_at`). */
export type EndReader = (end: "from" | "to", ids: readonly string[]) => Promise<Sparse>;

export interface DeltaReads {
  readonly from: Sparse;
  readonly to: Sparse;
  /** The head the reads were made against: a record not in `from` and `to` is as it is here. */
  readonly headNow?: Elements;
}

/** Most read rounds: changed ids, what they name, then those records' types. */
const MAX_ROUNDS = 3;

/** Ids an element names that its measure, grouping or work reads: its host, its type and its phases. */
export function deltaReferencedIds(el: BimElement | null | undefined): string[] {
  if (!el) return [];
  const out: string[] = [];
  const host = hostIdOf(el);
  if (host !== null) out.push(host);
  if ("typeId" in el && typeof el.typeId === "string" && el.typeId !== "") out.push(el.typeId);
  for (const phase of [el.phaseCreated, el.phaseDemolished]) if (phase !== undefined) out.push(phase);
  return out;
}

export interface DeltaReadOptions {
  /**
   * The elements of the head the caller has in memory, taken before the
   * changed ids were asked for (a newer commit is then in those ids).
   * Needed for an exact answer: see above.
   */
  readonly headNow?: Elements;
  /** What a host holds in the head, for a caller that can't give `headNow`. */
  readonly hostedNow?: (hostId: string) => readonly string[];
  /** Ids changed after the range's later end, on the model `headNow` or `hostedNow` reads. */
  readonly laterChanged?: readonly string[];
}

/** Everything `quantityDeltaFromReads` needs for `changedIds`: one round of reads with `headNow`, else at most three. */
export async function readForQuantityDelta(changedIds: readonly string[], read: EndReader, options: DeltaReadOptions = {}): Promise<DeltaReads> {
  const { headNow, hostedNow, laterChanged = [] } = options;
  if (headNow) {
    const ids = changedIds.length > 0 ? [...new Set([...changedIds, ...laterChanged])] : [];
    if (ids.length === 0) return { from: {}, to: {}, headNow };
    const [a, b] = await Promise.all([read("from", ids), read("to", ids)]);
    return { from: Object.fromEntries(ids.map((id) => [id, a[id] ?? null])), to: Object.fromEntries(ids.map((id) => [id, b[id] ?? null])), headNow };
  }
  const from: Record<string, BimElement | null> = {};
  const to: Record<string, BimElement | null> = {};
  const seen = new Set<string>();
  let wanted = [...new Set(changedIds)];
  for (let round = 0; round < MAX_ROUNDS && wanted.length > 0; round++) {
    for (const id of wanted) seen.add(id);
    const [a, b] = await Promise.all([read("from", wanted), read("to", wanted)]);
    const next = new Set<string>();
    for (const id of wanted) {
      from[id] = a[id] ?? null;
      to[id] = b[id] ?? null;
      for (const ref of [...deltaReferencedIds(from[id]), ...deltaReferencedIds(to[id])]) if (!seen.has(ref)) next.add(ref);
    }
    if (round === 0) {
      const hosts = new Set<string>();
      for (const id of wanted) {
        for (const host of [hostIdOf(from[id] ?? undefined), hostIdOf(to[id] ?? undefined)]) if (host !== null) hosts.add(host);
        // A changed element may itself be a host whose held elements changed elsewhere.
        hosts.add(id);
      }
      if (hostedNow) for (const host of hosts) for (const held of hostedNow(host)) if (!seen.has(held)) next.add(held);
      if (hosts.size > 0) for (const id of laterChanged) if (!seen.has(id)) next.add(id);
    }
    wanted = [...next];
  }
  return { from, to };
}

function present(records: Sparse): Record<string, BimElement> {
  const out: Record<string, BimElement> = {};
  for (const [id, el] of Object.entries(records)) if (el) out[id] = el;
  return out;
}

/** One end of the range: the head with the records that changed since put back. Shares everything else with it. */
function endFrom(headNow: Elements, records: Sparse): Elements {
  const draft = draftElements(headNow);
  for (const [id, el] of Object.entries(records)) {
    if (el) draft[id] = el;
    else delete draft[id];
  }
  return freezeElements(draft);
}

/** The quantity deltas for `changedIds` from sparse reads at both ends. Equals `quantityDeltasBetween` over the full models when the reads were made with `headNow`. */
export function quantityDeltaFromReads(reads: DeltaReads, changedIds: readonly string[], options: QuantityDeltaOptions = {}): QuantityDeltaEvidence[] {
  const { headNow } = reads;
  if (!headNow || changedIds.length === 0) return quantityDeltasBetween(present(reads.from), present(reads.to), changedIds, options);
  const from = endFrom(headNow, reads.from);
  const touched = Object.keys(reads.from);
  // The head keeps its indexes between comparisons; each end only moves what changed since.
  warmReaders(headNow);
  carryHostedIndex(headNow, from, touched);
  carryReaders(headNow, from, touched);
  const to = endFrom(headNow, reads.to);
  if (options.byWork) {
    organizationOf({ elements: headNow, connections: [] });
    for (const end of [from, to]) carryOrganization(headNow, end, touched);
  }
  return quantityDeltasBetween(from, to, changedIds, options);
}
