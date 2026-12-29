// SPDX-License-Identifier: Apache-2.0
import { measure, type Measure } from "@permitzip/bim-units";
import { lengthOptionIn } from "./length-option";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/** `civil.zoningEnvelope`: the buildable footprint a parcel's setbacks leave, derived from the parcel outline. */

export type CivilEdgeRole = "front" | "side" | "rear";

/**
 * One setback: a length with its source, or `fromParcel: true` for the feet value `civil.setZoningRequirements`
 * stored on the parcel. Only `verified: true` counts as checked against the code.
 */
export type CivilSetbackControl =
  | { readonly value: Measure; readonly source: string; readonly verified?: boolean }
  | { readonly fromParcel: true; readonly source?: string; readonly verified?: boolean };

export interface CivilZoningEnvelopeSpec {
  /** "imperial" (ft, sf) or "metric" (m, m²) for the words in messages and sheets. Figures come back as measures either way. */
  readonly display: "imperial" | "metric";
  /** One role per parcel edge, in outline order: edge 0 runs from the parcel's first point to its second. */
  readonly edges?: readonly CivilEdgeRole[];
  /** The setback for each role the edges use, with its source. A role with none stated gives `not_checked` naming it. */
  readonly setbacks?: { readonly front?: CivilSetbackControl; readonly side?: CivilSetbackControl; readonly rear?: CivilSetbackControl };
  /** The drawn setback zone to check. Left out: the one `civil.setback` zone inside the parcel, if there is exactly one. */
  readonly drawnZone?: string;
}

export interface CivilZoningEnvelope {
  readonly schema: "civil-zoning-envelope/1";
  readonly parcelId: string;
  readonly parcelName: string | null;
  /** derived: every edge has a role and a verified setback. not_checked: a role or setback is missing (no footprint) or unverified (footprint shown). blocked: no parcel outline, or the offset can't be worked. */
  readonly state: "derived" | "not_checked" | "blocked";
  /** exact for a convex parcel; approximate for a concave one (edges moved in, corners mitred). Null with no footprint. */
  readonly geometry: "exact" | "approximate" | null;
  readonly reasons: readonly string[];
  readonly missing: readonly string[];
  readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly parcelArea: Measure | null;
  /** Counter-clockwise plan points. Empty when the setbacks leave nothing; null when not worked. */
  readonly footprint: readonly PlanPoint[] | null;
  readonly footprintArea: Measure | null;
  readonly edges: readonly {
    readonly index: number; readonly role: CivilEdgeRole | null; readonly from: PlanPoint; readonly to: PlanPoint; readonly length: Measure;
    readonly setback: Measure | null; readonly source: string | null; readonly verified: boolean;
  }[];
  /** The drawn setback zone, checked against the footprint. matches / inside: it fits. outside: it reaches past a setback. */
  readonly drawn: {
    readonly zoneId: string; readonly zoneName: string | null; readonly area: Measure;
    readonly fit: "matches" | "inside" | "outside"; readonly message: string;
    /** Exact footprints only: each edge the drawn zone comes too close to, and by how much. */
    readonly breaches: readonly { readonly edge: number; readonly role: CivilEdgeRole; readonly over: Measure }[];
  } | null;
}

interface Mm { readonly x: number; readonly y: number }
interface ZoningEnvelopeRead {
  readonly schema: "civil-zoning-envelope/1"; readonly parcelId: string; readonly parcelName: string | null;
  readonly state: CivilZoningEnvelope["state"]; readonly geometry: CivilZoningEnvelope["geometry"];
  readonly reasons: readonly string[]; readonly missing: readonly string[]; readonly unverified: readonly string[];
  readonly display: "imperial" | "metric"; readonly parcelAreaMm2: number | null;
  readonly footprint: readonly Mm[] | null; readonly footprintAreaMm2: number | null;
  readonly edges: readonly { readonly index: number; readonly role: CivilEdgeRole | null; readonly from: Mm; readonly to: Mm; readonly lengthMm: number; readonly setbackMm: number | null; readonly source: string | null; readonly verified: boolean }[];
  readonly drawn: {
    readonly zoneId: string; readonly zoneName: string | null; readonly areaMm2: number; readonly fit: "matches" | "inside" | "outside"; readonly message: string;
    readonly breaches: readonly { readonly edge: number; readonly role: CivilEdgeRole; readonly overMm: number }[];
  } | null;
}

export const ZONING_ENVELOPE_OPTIONS = knownOptionKeys<CivilZoningEnvelopeSpec>({ display: true, edges: true, setbacks: true, drawnZone: true });
const SETBACK_ROLES = knownOptionKeys<NonNullable<CivilZoningEnvelopeSpec["setbacks"]>>({ front: true, side: true, rear: true });

/** The `civil.zoning_envelope` read's input (lengths in mm). */
function readInput(parcelId: string, spec: CivilZoningEnvelopeSpec, fn: string) {
  assertKnownOptions(spec, ZONING_ENVELOPE_OPTIONS, fn);
  if (spec.setbacks) assertKnownOptions(spec.setbacks, SETBACK_ROLES, `${fn} setbacks`);
  const setbacks: Record<string, unknown> = {};
  for (const [role, s] of Object.entries(spec.setbacks ?? {}) as [CivilEdgeRole, CivilSetbackControl | undefined][]) {
    if (s === undefined) continue;
    if ("fromParcel" in s) {
      setbacks[role] = s;
      continue;
    }
    if (s?.value?.kind !== "length") throw new ScriptRunError(`${fn}: setbacks.${role}.value must be a length measure such as units.ft(15).`);
    const { value, ...rest } = s;
    setbacks[role] = { ...rest, valueMm: lengthOptionIn(value, "mm", `${fn}: setbacks.${role}.value`) };
  }
  return {
    parcelId,
    display: spec.display,
    ...(spec.edges !== undefined ? { edges: spec.edges } : {}),
    ...(spec.setbacks !== undefined ? { setbacks } : {}),
    ...(spec.drawnZone !== undefined ? { drawnZoneId: spec.drawnZone } : {}),
  };
}

export function zoningEnvelope(ctx: ScriptContext, parcelId: string, spec: CivilZoningEnvelopeSpec): CivilZoningEnvelope {
  const out = ctx.read<ZoningEnvelopeRead>("civil.zoning_envelope", readInput(parcelId, spec, "civil.zoningEnvelope"));
  const len = (mm: number) => measure("length", mm, "mm");
  const area = (mm2: number | null) => (mm2 === null ? null : measure("area", mm2, "mm2"));
  const at = (p: Mm): PlanPoint => ({ x: len(p.x), y: len(p.y) });
  return {
    schema: out.schema, parcelId: out.parcelId, parcelName: out.parcelName, state: out.state, geometry: out.geometry,
    reasons: out.reasons, missing: out.missing, unverified: out.unverified, display: out.display,
    parcelArea: area(out.parcelAreaMm2),
    footprint: out.footprint === null ? null : out.footprint.map(at),
    footprintArea: area(out.footprintAreaMm2),
    edges: out.edges.map((e) => ({
      index: e.index, role: e.role, from: at(e.from), to: at(e.to), length: len(e.lengthMm),
      setback: e.setbackMm === null ? null : len(e.setbackMm), source: e.source, verified: e.verified,
    })),
    drawn: out.drawn === null ? null : {
      zoneId: out.drawn.zoneId, zoneName: out.drawn.zoneName, area: measure("area", out.drawn.areaMm2, "mm2"), fit: out.drawn.fit, message: out.drawn.message,
      breaches: out.drawn.breaches.map((b) => ({ edge: b.edge, role: b.role, over: len(b.overMm) })),
    },
  };
}
