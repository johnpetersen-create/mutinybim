// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { ELEMENT_ID_MAX_LENGTH } from "@permitzip/bim-kernel";

export const MAX_BUCKET_RECEIPTS = 2000;
export const LEGACY_BUCKET_WARNING = "Older bucket receipts can't be replayed. Their haul totals are still available.";

const positive = z.number().min(0.001).max(1e7);
const haul = z.strictObject({
  swellLow: z.number().min(1).max(2), swellHigh: z.number().min(1).max(2),
  bankKgPerM3: positive, payloadKg: positive, bodyM3: positive,
}).refine(v => v.swellLow <= v.swellHigh, "Put the smaller swell factor first.");

export const bucketCutSchema = z.strictObject({
  type: z.literal("civil.bucket_cut"),
  surfaceId: z.string().trim().min(1).max(200).describe("a proposed grading surface"),
  expectedVersion: z.number().int().nonnegative().describe("the surface's version when you read it; a bite aimed at older ground is refused"),
  label: z.string().trim().min(1).max(100).describe("your name for this work; the haul totals are grouped by it"),
  phaseId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH).optional().describe("the model phase of the cut; leave it out only while New construction is the active phase"),
  eastMm: z.number().finite().describe("centre of the bite, model x"),
  northMm: z.number().finite().describe("centre of the bite, model y"),
  widthMm: z.number().min(10).max(20000).describe("along model x"),
  lengthMm: z.number().min(10).max(20000).describe("along model y"),
  depthMm: z.number().min(1).max(5000).describe("at the centre, tapering to zero at the rim: volume is width × length × depth / 3"),
  haul: haul.describe("your site's figures, none are assumed: loose volume per in-place volume, in-place density, and one truck's payload and body volume"),
});
export type Bite = z.output<typeof bucketCutSchema>;

// Use the command's own ranges for saved geometry. The ordinal distinguishes
// even identical bites within a batch, where the surface version stays put.
const placement = bucketCutSchema.omit({ type: true, label: true, phaseId: true, haul: true });
export type BucketPlacement = z.output<typeof placement>;
const replay = z.looseObject({
  ...placement.shape, version: z.literal(1), id: z.string().min(1), ordinal: z.number().int().min(1).max(MAX_BUCKET_RECEIPTS),
});
export type SavedBucketCut = z.output<typeof replay>;

// A fixed tuple makes the id independent of property order, model revision,
// actor and request key. Use the resolved phase, including for a preview.
function cutId(b: BucketPlacement, phaseId: string, ordinal: number) {
  return JSON.stringify([b.surfaceId, b.expectedVersion, ordinal, phaseId, b.eastMm, b.northMm, b.widthMm, b.lengthMm, b.depthMm]);
}

function bankVolume(b: BucketPlacement) {
  return b.widthMm * b.lengthMm * b.depthMm / 3e9;
}

// A saved receipt carries redundant quantities. Check their arithmetic before
// pooling or adding another bite; valid positive numbers alone do not suffice.
function receiptQuantityMatches(actual: number, expected: number): boolean {
  return Number.isFinite(expected) && Math.abs(actual - expected) <= Math.abs(expected) * 8 * Number.EPSILON;
}

// Loose, so what a newer version saves with a bite is kept, not dropped.
const receipt = z.looseObject({
  replay: replay.optional(),
  label: bucketCutSchema.shape.label, phaseId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH), bankM3: z.number().positive(),
  looseLowM3: z.number().positive(), looseHighM3: z.number().positive(),
  massKg: z.number().positive(), loadsLow: z.number().int().positive(), loadsHigh: z.number().int().positive(), haul: haul.loose(),
}).refine((row) => {
  const { bankM3, haul, replay: cut } = row;
  if (cut && (cut.id !== cutId(cut, row.phaseId, cut.ordinal) || !receiptQuantityMatches(bankM3, bankVolume(cut)))) return false;
  if (!cut && Object.hasOwn(row, "replay")) return false;
  const mass = bankM3 * haul.bankKgPerM3;
  const low = bankM3 * haul.swellLow, high = bankM3 * haul.swellHigh;
  return receiptQuantityMatches(row.massKg, mass) &&
    receiptQuantityMatches(row.looseLowM3, low) && receiptQuantityMatches(row.looseHighM3, high) &&
    row.looseLowM3 <= row.looseHighM3 && row.loadsLow <= row.loadsHigh &&
    row.loadsLow === haulTrips(low, mass, haul.bodyM3, haul.payloadKg) &&
    row.loadsHigh === haulTrips(high, mass, haul.bodyM3, haul.payloadKg);
}, "The saved bite quantities do not match its haul figures.");
const ledger = z.array(receipt);

export function makeBucketReceipt(b: Bite, phaseId: string, ordinal: number) {
  const { surfaceId, expectedVersion, eastMm, northMm, widthMm, lengthMm, depthMm, haul: h } = b;
  // After checking the clipped pyramid, use the analytic integral to avoid
  // adding a truck from summation error at an integer load boundary.
  const bankM3 = bankVolume(b), massKg = bankM3 * h.bankKgPerM3;
  const loads = (factor: number) => haulTrips(bankM3 * factor, massKg, h.bodyM3, h.payloadKg);
  return receipt.safeParse({
    label: b.label, phaseId, bankM3, massKg, haul: h, looseLowM3: bankM3 * h.swellLow,
    looseHighM3: bankM3 * h.swellHigh, loadsLow: loads(h.swellLow), loadsHigh: loads(h.swellHigh),
    replay: { version: 1, id: cutId(b, phaseId, ordinal), ordinal, surfaceId, expectedVersion, eastMm, northMm, widthMm, lengthMm, depthMm },
  });
}

/** The bites saved on a surface, or null when what is saved can't be read. */
export function bucketReceipts(surface: object) {
  if (!Object.hasOwn(surface, "bucketReceipts")) return [];
  const raw: unknown = Reflect.get(surface, "bucketReceipts");
  if (!Array.isArray(raw) || raw.length > MAX_BUCKET_RECEIPTS) return null;
  const parsed = ledger.safeParse(raw);
  if (!parsed.success) return null;
  // Each new receipt occupies one unique slot in the saved history, even
  // if the file was reordered. Only legacy rows can leave slots unnumbered.
  // Check this before totalling haul or appending, as well as during replay.
  const versions = new Array<number | undefined>(parsed.data.length);
  for (const { replay: cut } of parsed.data) {
    if (!cut) continue;
    if ("id" in surface && cut.surfaceId !== surface.id) return null;
    const slot = cut.ordinal - 1;
    if (slot >= versions.length || versions[slot] !== undefined) return null;
    versions[slot] = cut.expectedVersion;
  }
  let prior = 0;
  for (const version of versions) {
    if (version === undefined) continue;
    if (version < prior) return null;
    prior = version;
  }
  return parsed.data;
}

// Bound arithmetic noise for positive terms and cap the adjustment at a
// ten-millionth of a trip. Never round a positive quantity to zero.
function haulTrips(loose: number, mass: number, body: number, payload: number, bites = 1) {
  const ratio = Math.max(loose / body, mass / payload);
  const nearest = Math.round(ratio);
  const roundoff = Math.min(1e-7, (bites + 6) * Number.EPSILON * ratio);
  return nearest > 0 && Math.abs(ratio - nearest) <= roundoff ? nearest : Math.ceil(ratio);
}

/** Pool bites with the same label, phase and truck before rounding to trips.
 * Null when the saved bites can't be read. */
export function bucketHaulSummary(surface: object) {
  return readBucketHaul(surface)?.haul ?? null;
}

export function readBucketHaul(surface: object) {
  const receipts = bucketReceipts(surface);
  if (!receipts) return null;
  const groups = new Map<string, {
    label: string; phaseId: string; bodyM3: number; payloadKg: number; bankM3: number; massKg: number;
    looseLowM3: number; looseHighM3: number; bites: number;
  }>();
  for (const row of receipts) {
    const { label, phaseId, haul: { bodyM3, payloadKg } } = row;
    const key = JSON.stringify([phaseId, label, bodyM3, payloadKg]);
    const totals = groups.get(key) ?? {
      label, phaseId, bodyM3, payloadKg, bankM3: 0, massKg: 0, looseLowM3: 0, looseHighM3: 0, bites: 0,
    };
    totals.bankM3 += row.bankM3;
    totals.massKg += row.massKg;
    totals.looseLowM3 += row.looseLowM3;
    totals.looseHighM3 += row.looseHighM3;
    totals.bites++;
    groups.set(key, totals);
  }
  const haul = Array.from(groups.values(), totals => {
    const loads = (loose: number) => haulTrips(loose, totals.massKg, totals.bodyM3, totals.payloadKg, totals.bites);
    return { ...totals, loadsLow: loads(totals.looseLowM3), loadsHigh: loads(totals.looseHighM3) };
  });
  return receipts.some(row => !row.replay) ? { haul, replayWarning: LEGACY_BUCKET_WARNING } : { haul };
}
