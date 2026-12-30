// SPDX-License-Identifier: Apache-2.0
import { ratedCrossings, type FirestopListing, type RatedCrossingReport } from "@permitzip/bim-pack-architecture";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** Limits you typed from one firestop listing. Leave out a limit you didn't read. */
export interface FirestopListingSpec {
  /** The text the note holds to name it. */
  readonly id: string;
  /** Where you read the limits: the document and its date or edition. */
  readonly source: string;
  /** The hours it is listed for. */
  readonly hours: number;
  readonly hosts: readonly ("wall" | "slab")[];
  /** The least thickness of the wall or floor. */
  readonly minHostThickness?: Measure;
  readonly runs: readonly ("pipe" | "duct" | "conduit" | "profile")[];
  /** Materials as the run stores them, such as "copper". */
  readonly materials?: readonly string[];
  /** The largest outside diameter or longer side, insulation left out. */
  readonly maxSize?: Measure;
  readonly insulated?: "yes" | "no" | "either";
  /** The least space round the run in its hole, insulation included. */
  readonly minSpace?: Measure;
}

export interface RatedCrossingSpec {
  /** Only these walls and floors. Default: every one with a fire rating. */
  readonly hostIds?: readonly string[];
  /** The parameter that holds each crossing's firestop note, on the opening or on the run. */
  readonly evidenceKey?: string;
  /** Limits typed from the listings the notes name, to compare each crossing with. Needs evidenceKey. */
  readonly listings?: readonly FirestopListingSpec[];
  /** Only the rated walls round these fire compartments, by id. Not with hostIds. */
  readonly compartmentIds?: readonly string[];
}

const HELPER = "building.ratedCrossings";
const OPTIONS = knownOptionKeys<RatedCrossingSpec>({ hostIds: true, evidenceKey: true, listings: true, compartmentIds: true });
const LISTING_OPTIONS = knownOptionKeys<FirestopListingSpec>({ id: true, source: true, hours: true, hosts: true, minHostThickness: true, runs: true, materials: true, maxSize: true, insulated: true, minSpace: true });

function listingOf(spec: FirestopListingSpec): FirestopListing {
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${HELPER}: give each listing as an object with an id and its limits.`);
  assertKnownOptions(spec, LISTING_OPTIONS, "ratedCrossings.listings");
  const mm = (value: Measure | undefined, what: string): number | undefined => {
    if (value === undefined) return undefined;
    if (value?.kind !== "length") throw new ScriptRunError(`${HELPER}: the ${what} of ${spec.id} must be a length with a unit, such as units.in(4).`);
    return measureIn(value, "mm");
  };
  if (!Array.isArray(spec.hosts) || !Array.isArray(spec.runs)) throw new ScriptRunError(`${HELPER}: ${spec.id} needs hosts and runs, the kinds of wall or floor and run its listing covers.`);
  const minHostMm = mm(spec.minHostThickness, "least thickness"), maxSizeMm = mm(spec.maxSize, "largest size"), minSpaceMm = mm(spec.minSpace, "least space");
  return {
    id: spec.id, source: spec.source, hours: spec.hours, hostKinds: spec.hosts, domains: spec.runs, ...(spec.materials !== undefined ? { materials: spec.materials } : {}), ...(spec.insulated !== undefined ? { insulated: spec.insulated } : {}),
    ...(minHostMm === undefined ? {} : { minHostMm }), ...(maxSizeMm === undefined ? {} : { maxSizeMm }), ...(minSpaceMm === undefined ? {} : { minSpaceMm }),
  };
}

export function readRatedCrossings(ctx: ScriptContext, spec: RatedCrossingSpec): RatedCrossingReport {
  assertKnownOptions(spec, OPTIONS, "ratedCrossings");
  const { listings, ...rest } = spec;
  if (listings !== undefined && !Array.isArray(listings)) throw new ScriptRunError(`${HELPER}: give listings as an array.`);
  const typed = listings?.map(listingOf);
  return onCompleteWorking(ctx, HELPER, (model) => {
    const read = ratedCrossings(model, { ...rest, ...(typed ? { listings: typed } : {}) });
    if ("refused" in read) throw new ScriptRunError(`${HELPER}: ${read.refused}`);
    return read;
  });
}
