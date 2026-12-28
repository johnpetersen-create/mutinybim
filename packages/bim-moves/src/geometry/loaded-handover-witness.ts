// SPDX-License-Identifier: Apache-2.0
/** Independent reader for a declared ordered sequence of load holders. */
import { isPlainData, canonicalJson, sameCanonicalJson, sha384Digest } from "@permitzip/bim-kernel";
import { z } from "zod";

export const handoverDigest = (value: unknown) => sha384Digest(new TextEncoder().encode(canonicalJson(value)));

const interval = z.tuple([z.number(), z.number()]);
const grade = z.enum(["met", "short", "not_proven"]);
const id = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const names = z.array(id).max(16);
const declared = z.strictObject({
  domain: interval, loadN: interval,
  holders: z.array(z.strictObject({ id, engages: interval, releases: interval, capacityN: interval })).min(1).max(16),
});
const evidence = z.strictObject({
  verdict: grade,
  stop: z.enum(["drop", "no_overlap", "capacity_or_holder_state_uncertain", "overlap_uncertain"]).nullable(),
  failure: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("drop"), range: interval }),
    z.strictObject({ kind: z.literal("no_overlap"), from: id, to: id }),
  ]).nullable(),
  verified: interval.nullable(),
  cells: z.array(z.strictObject({ range: interval, guaranteed: names, possible: names, supportN: interval, status: grade })).max(65),
  transfers: z.array(z.strictObject({ from: id, to: id, overlap: interval, status: grade })).max(15),
});
const digest = z.string().regex(/^sha384:[0-9a-f]{96}$/);
const envelope = z.strictObject({
  schema: z.literal("mutiny.spatial/2"), kind: z.literal("loaded-handover"),
  request: declared, result: evidence, travelDigest: digest, obstacleDigest: digest, digest, storedDigest: digest,
});
// A malformed declaration can be recorded only alongside an empty unsupported result.
const unsupported = envelope.extend({
  request: z.json(),
  result: z.strictObject({
    verdict: z.literal("not_proven"), stop: z.literal("unsupported_input"), failure: z.null(), verified: z.null(),
    cells: z.tuple([]), transfers: z.tuple([]),
  }),
});

type Obj = Record<string, unknown>;
type Band = readonly [number, number];
const obj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const known = (v: Obj, keys: readonly string[]) => Object.keys(v).every(k => keys.includes(k));
const exact = (v: Obj, keys: readonly string[]) => Object.keys(v).length === keys.length && known(v, keys);
const requestKeys = ["domain", "loadN", "holders"];
const holderKeys = ["id", "engages", "releases", "capacityN"];

const finite = (v: unknown, cap = 1e8): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= cap;
function pair(v: unknown, cap = 1e8): v is Band {
  if (!Array.isArray(v) || v.length !== 2) return false;
  const entries: readonly unknown[] = v;
  const [lo, hi] = entries;
  return finite(lo, cap) && finite(hi, cap) && lo <= hi;
}
const eq = sameCanonicalJson;
const bits = new DataView(new ArrayBuffer(8));
function up(x: number) {
  if (x === 0) return Number.MIN_VALUE;
  bits.setFloat64(0, x);
  bits.setBigUint64(0, bits.getBigUint64(0) + (x > 0 ? 1n : -1n));
  return bits.getFloat64(0);
}
const down = (x: number) => -up(-x);
type Holder = { id: string; engages: Band; releases: Band; capacityN: Band };
function parse(v: unknown): Holder | null {
  if (!obj(v) || !exact(v, holderKeys) || typeof v.id !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(v.id)
    || !pair(v.engages) || !pair(v.releases) || !pair(v.capacityN)
    || v.engages[1] > v.releases[0] || v.capacityN[0] < 0) return null;
  return { id: v.id, engages: v.engages, releases: v.releases, capacityN: v.capacityN };
}

export function checkLoadedHandoverWitness(value: unknown): { accepted: boolean; reason: string | null } {
  const pass = { accepted: true, reason: null };
  const fail = (reason: string) => ({ accepted: false, reason });
  try {
    if (!isPlainData(value)) return fail("shape");
    const parsed = z.union([envelope, unsupported]).safeParse(value);
    if (!parsed.success) return fail("shape");
    const { schema, kind, request, result, travelDigest, obstacleDigest, digest, storedDigest } = parsed.data;
    const { verdict, stop, failure, verified, cells, transfers } = result;
    if (handoverDigest(request) !== travelDigest || handoverDigest({ verdict, stop, failure, verified }) !== obstacleDigest
      || handoverDigest({ schema, kind, travelDigest, obstacleDigest }) !== digest
      || handoverDigest({ schema, kind, request, result, travelDigest, obstacleDigest }) !== storedDigest) return fail("digest");
    // Missing/malformed declared fields may receive a genuine unsupported receipt; extra claims never may.
    if (obj(request) && (!known(request, requestKeys) || (Array.isArray(request.holders)
      && request.holders.some(h => obj(h) && !known(h, holderKeys))))) return fail("shape");
    const { domain, loadN, holders: rawHolders } = obj(request) ? request : {};
    const holders = Array.isArray(rawHolders) && rawHolders.length <= 16 ? rawHolders.map(parse) : [];
    const active = holders.filter(h => h !== null);
    if (!holders.length || active.length !== holders.length || new Set(active.map(h => h.id)).size !== holders.length ||
      !pair(domain) || !(domain[0] < domain[1]) || !pair(loadN) || loadN[0] <= 0) {
      return verdict === "not_proven" && stop === "unsupported_input" && verified === null
        && failure === null && !cells.length && !transfers.length ? pass : fail("unsupported-input");
    }
    const [start, end] = domain;
    const boundary = new Set([start, end]);
    for (const h of active) for (const t of [...h.engages, ...h.releases]) if (start < t && t < end) boundary.add(t);
    const cuts = Array.from(boundary).sort((a, b) => a - b);
    if (cells.length !== cuts.length - 1 || transfers.length !== active.length - 1) return fail("tiling");
    let prefix = end, open = true;
    let found: unknown = null;
    for (let k = 1; k < cuts.length; k++) {
      const a = cuts[k - 1], b = cuts[k];
      if (a === undefined || b === undefined) return fail("tiling");
      let worst = 0, best = 0;
      const must: string[] = [], may: string[] = [];
      for (const h of active) {
        // Whole closed cell supported in every realization; use its worst capacity.
        if (a >= h.engages[1] && b <= h.releases[0]) {
          worst = Math.max(worst, h.capacityN[0]); must.push(h.id);
        }
        // Open interval intersection checks best realization; isolated meeting points are not support for an open cell.
        if (Math.max(a, h.engages[0]) < Math.min(b, h.releases[1])) {
          best = Math.max(best, h.capacityN[1]); may.push(h.id);
        }
      }
      const grade = worst >= loadN[1] ? "met" : best < loadN[0] ? "short" : "not_proven";
      if (!eq(cells[k - 1], { range: [a, b], guaranteed: must, possible: may, supportN: [worst, best], status: grade })) return fail("cell-physics");
      if (grade !== "met" && open) { prefix = a; open = false; }
      if (grade === "short" && !found) found = { kind: "drop", range: [a, b] };
    }
    let pending = false, bad: unknown = null;
    for (let k = 1; k < active.length; k++) {
      const a = active[k - 1], b = active[k], t: unknown = transfers[k - 1];
      if (!a || !b) return fail("tiling");
      const guaranteedClose = Math.min(end, a.releases[0], b.releases[0]);
      const guaranteedOpen = Math.max(start, a.engages[1], b.engages[1]);
      const possibleClose = Math.min(end, a.releases[1], b.releases[1]);
      const possibleOpen = Math.max(start, a.engages[0], b.engages[0]);
      const grade = guaranteedClose > guaranteedOpen ? "met" : possibleClose <= possibleOpen ? "short" : "not_proven";
      if (!obj(t) || !exact(t, ["from", "to", "overlap", "status"]) || t.from !== a.id || t.to !== b.id || t.status !== grade || !pair(t.overlap, 3e8)
        || t.overlap[0] > down(guaranteedClose - guaranteedOpen) || t.overlap[1] < up(possibleClose - possibleOpen)) return fail("overlap-physics");
      if (grade === "not_proven") pending = true;
      if (grade === "short" && !bad) bad = { kind: "no_overlap", from: a.id, to: b.id };
    }
    const expected = found || bad;
    const grade = expected ? "short" : !open || pending ? "not_proven" : "met";
    const why = found ? "drop" : bad ? "no_overlap" : !open ? "capacity_or_holder_state_uncertain" : pending ? "overlap_uncertain" : null;
    const span = bad || pending || prefix === start ? null : [start, prefix];
    return grade === verdict && why === stop && eq(failure, expected) && eq(verified, span) ? pass : fail("summary");
  } catch { return fail("malformed"); }
}

/** An accepted self-contained receipt answers its embedded declaration only.
 * Supply the current declaration separately to prevent a stale receipt being treated as current. */
export function checkLoadedHandoverForRequest(value: unknown, expected: unknown): { accepted: boolean; reason: string | null } {
  try {
    const mismatch = { accepted: false, reason: "request-mismatch" };
    if (!isPlainData(expected) || !obj(value)) return mismatch;
    // Validate the receipt before comparing its request. Reading request first can invoke a getter.
    const checked = checkLoadedHandoverWitness(value);
    if (!checked.accepted) return checked;
    return eq(value.request, expected) ? checked : mismatch;
  } catch { return { accepted: false, reason: "malformed" }; }
}
