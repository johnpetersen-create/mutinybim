// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray, pipeDims, pipeSpec, RUN_DOMAINS, sizeHeight, sizeWidth, tradeSizeEnvelope, type RunSegment, type RunSize, type Slab, type Wall } from "@permitzip/bim-kernel";

/**
 * The limits a person typed from one firestop listing, and whether a modeled crossing is inside them (#231). Nothing
 * here holds a listing or looks one up, so a match is with what was typed, never with the listing itself.
 */
export interface FirestopListing {
  /** The text a crossing's note must hold to name this listing. Case and space at the ends don't count. */
  readonly id: string;
  /** Where the limits were read: the document and its date or edition. */
  readonly source: string;
  /** The hours it is listed for. */
  readonly hours: number;
  readonly hostKinds: readonly ("wall" | "slab")[];
  /** The least thickness of the wall or floor, mm. */
  readonly minHostMm?: number;
  /** `pipe`, `duct`, `conduit` or `profile`. */
  readonly domains: readonly string[];
  /** Materials as the run stores them, such as `copper`. */
  readonly materials?: readonly string[];
  /** The largest outside diameter or longer side, insulation left out, mm. */
  readonly maxSizeMm?: number;
  /** Whether it covers an insulated run. Absent: it wasn't typed, so an insulated run is not known. */
  readonly insulated?: "yes" | "no" | "either";
  /** The least space round the run, insulation included, mm. */
  readonly minSpaceMm?: number;
}

export type FirestopLimit = "hours" | "host_kind" | "host_thickness" | "run_kind" | "material" | "size" | "insulation" | "space" | "way";
/** `within`: inside every limit typed. `outside`: past at least one. `not_known`: past none, and at least one couldn't be read. `no_listing`: no listing given has that name. */
export type FirestopMatch = "within" | "outside" | "not_known" | "no_listing";
export interface FirestopComparison {
  readonly match: FirestopMatch;
  readonly listingId: string | null;
  /** Limits it is past, then limits that couldn't be read. */
  readonly outside: readonly FirestopLimit[];
  readonly notKnown: readonly FirestopLimit[];
}

// Allow only floating-point noise from unit conversion and the projection onto the host faces.
const EPS_MM = 1e-7;
const DOMAINS: ReadonlySet<string> = new Set(RUN_DOMAINS);

function validList(items: readonly string[], valid: (value: string) => boolean): boolean {
  if (!isReadonlyArray(items) || !items.length) return false;
  for (const item of items) if (typeof item !== "string" || !valid(item)) return false;
  return true;
}

/** Only a known product diameter can verify a listing. Nominal sizes and upper bounds can still locate a crossing. */
export function listingSection(size: RunSize): RunSize | null {
  if (size.shape === "pipe") {
    // The fallback material can draw an unavailable add-on product but cannot verify its diameter.
    if (size.materialId && !pipeSpec(size.materialId, size.spec)) return null;
    const dims = pipeDims(size);
    return dims.listed ? { shape: "round", diameter: dims.odMm } : null;
  }
  if (size.shape === "conduit") {
    const envelope = tradeSizeEnvelope(size);
    return envelope?.basis === "standard" ? { shape: "round", diameter: envelope.diameterMm } : null;
  }
  return size;
}

export const listingKey = (id: string): string => id.trim().toLowerCase();

/** Why these can't be used, or null. */
export function wrongListings(listings: readonly FirestopListing[]): string | null {
  if (!isReadonlyArray(listings)) return "Give listings as an array.";
  const seen = new Set<string>();
  for (const l of listings) {
    const key = typeof l?.id === "string" ? listingKey(l.id) : "";
    if (key === "") return "Give each listing its id, as the notes write it.";
    if (seen.has(key)) return `${l.id} is listed twice. Give each listing once.`;
    seen.add(key);
    if (typeof l.source !== "string" || l.source.trim() === "") return `${l.id}: say where its limits were read.`;
    if (!(Number.isFinite(l.hours) && l.hours > 0)) return `${l.id}: hours must be above 0.`;
    if (!validList(l.hostKinds, (k) => k === "wall" || k === "slab")) return `${l.id}: hostKinds is "wall", "slab" or both.`;
    if (!validList(l.domains, (d) => DOMAINS.has(d))) return `${l.id}: domains is a list of "pipe", "duct", "conduit" and "profile".`;
    if (l.materials !== undefined && !validList(l.materials, (m) => m.trim() !== "")) return `${l.id}: name at least one material, or leave materials out.`;
    if (l.insulated !== undefined && !["yes", "no", "either"].includes(l.insulated)) return `${l.id}: insulated is "yes", "no" or "either".`;
    if ([l.minHostMm, l.maxSizeMm, l.minSpaceMm].some((v) => v !== undefined && !(Number.isFinite(v) && v >= 0))) return `${l.id}: a limit can't be negative.`;
  }
  return null;
}

/** `spaceMm` is null when no hole is modeled or the space can't be measured. */
export function compareWithListing(listing: FirestopListing, host: Wall | Slab, hours: number, run: RunSegment, bare: RunSize | null, way: "through" | "inside" | "edge", spaceMm: number | null): FirestopComparison {
  const outside: FirestopLimit[] = [], notKnown: FirestopLimit[] = [];
  const check = (limit: FirestopLimit, ok: boolean | null): void => { if (ok === false) outside.push(limit); else if (ok === null) notKnown.push(limit); };
  check("hours", listing.hours >= hours);
  check("host_kind", listing.hostKinds.includes(host.kind));
  if (listing.minHostMm !== undefined) check("host_thickness", host.thickness >= listing.minHostMm - EPS_MM);
  check("run_kind", listing.domains.includes(run.domain));
  if (listing.materials) {
    const own = run.size.shape === "pipe" ? run.size.materialId ?? run.size.material : null;
    check("material", own === null ? null : listing.materials.some((m) => listingKey(m) === listingKey(own)));
  }
  if (listing.maxSizeMm !== undefined) {
    check("size", bare === null ? null : Math.max(sizeWidth(bare), sizeHeight(bare)) <= listing.maxSizeMm + EPS_MM);
  }
  const insulated = run.insulation !== undefined;
  if (listing.insulated === undefined) { if (insulated) check("insulation", null); }
  else if (listing.insulated !== "either") check("insulation", insulated === (listing.insulated === "yes"));
  if (listing.minSpaceMm !== undefined) check("space", spaceMm === null ? null : spaceMm >= listing.minSpaceMm - EPS_MM);
  // A listing is for something going straight through. One that ends in there or cuts the edge needs a person.
  if (way !== "through") check("way", null);
  return { match: outside.length > 0 ? "outside" : notKnown.length > 0 ? "not_known" : "within", listingId: listing.id, outside, notKnown };
}
