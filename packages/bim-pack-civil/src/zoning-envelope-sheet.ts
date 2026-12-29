import { asElementId, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { isZoneOfCivilClass } from "./site-zoning";
import { formatter } from "./site-yield";
import { EDGE_ROLES, evaluateUncheckedZoningEnvelope, type UncheckedZoningEnvelopeInput, type ZoningEnvelopeInput, type ZoningEnvelopeResult } from "./zoning-envelope";

/**
 * The zoning envelope as a live calculation sheet (`CALC_SHEET_POINT`). The
 * block's subject is the parcel; its options are the edge roles and the
 * stated setbacks, flat. Each time the sheet draws or prints, the template
 * derives the footprint again from the parcel as it is now and checks the
 * drawn setback zone against it: move a parcel corner, change a stored
 * setback or redraw the setback zone, and the sheet follows. Nothing is cached.
 */

export const ZONING_ENVELOPE_SHEET_ID = "civil.zoning_envelope";

const MM2_PER_FT2 = 304.8 * 304.8;

/** An envelope input as a sheet block's subject and flat options. Roles are one comma-separated string. */
export function zoningEnvelopeSheetOptions(input: ZoningEnvelopeInput): { readonly subjectId: string; readonly options: Readonly<Record<string, string | number | boolean>> } {
  const o: Record<string, string | number | boolean> = { display: input.display };
  if (input.edges !== undefined) o.edges = input.edges.join(",");
  if (input.drawnZoneId !== undefined) o.drawnZoneId = input.drawnZoneId;
  for (const role of EDGE_ROLES) {
    const s = input.setbacks?.[role];
    if (!s) continue;
    o[role] = "fromParcel" in s ? "parcel" : s.valueMm;
    if (s.source !== undefined) o[`${role}Source`] = s.source;
    if (s.verified !== undefined) o[`${role}Verified`] = s.verified;
  }
  return { subjectId: input.parcelId, options: o };
}

/** The envelope input back from a block's subject and options. A wrong type is passed on, so the read refuses it by name. */
export function zoningEnvelopeInputFromSheet(subjectId: string, options: Readonly<Record<string, unknown>> = {}): UncheckedZoningEnvelopeInput {
  const has = (key: string) => options[key] !== undefined;
  const setbacks: Record<string, unknown> = {};
  for (const role of EDGE_ROLES) {
    if (!has(role)) continue;
    const verified = has(`${role}Verified`) ? { verified: options[`${role}Verified`] } : {};
    const source = has(`${role}Source`) ? { source: options[`${role}Source`] } : {};
    setbacks[role] = options[role] === "parcel" ? { fromParcel: true, ...source, ...verified } : { valueMm: options[role], ...source, ...verified };
  }
  const edges = options.edges;
  return {
    parcelId: subjectId,
    display: options.display,
    ...(edges === undefined ? {} : { edges: typeof edges === "string" ? edges.split(",").map((r) => r.trim()) : edges }),
    setbacks,
    ...(has("drawnZoneId") ? { drawnZoneId: options.drawnZoneId } : {}),
  };
}

/** The words the sheet prints for an envelope's state. */
export function zoningEnvelopeStateWords(env: Pick<ZoningEnvelopeResult, "state" | "missing" | "geometry">): string {
  if (env.state === "derived") return env.geometry === "approximate" ? "DERIVED (APPROXIMATE)" : "DERIVED";
  if (env.state === "blocked") return "NOT DERIVED";
  return env.missing.length > 0 ? "NOT CHECKED (MISSING INPUT)" : "NOT CHECKED (UNVERIFIED)";
}

/** The sheet spec for a worked envelope (exported for tests and the Showcase). */
export function zoningEnvelopeSheetSpec(env: ZoningEnvelopeResult): CalcSheetSpec {
  const metric = env.display === "metric";
  const fmt = formatter(env.display);
  const areaUnit = metric ? "m²" : "sf";
  const area = (mm2: number | null) => (mm2 === null ? Number.NaN : Math.round(mm2 / (metric ? 1e6 : MM2_PER_FT2)));
  const resultRows: string[][] = [
    ["Result", zoningEnvelopeStateWords(env)],
    ...(env.drawn ? [["Drawn setback zone", env.drawn.message]] : []),
    ...env.reasons.map((r) => ["Why", r]),
  ];
  return {
    template: ZONING_ENVELOPE_SHEET_ID,
    title: `Zoning envelope: ${env.parcelName ?? env.parcelId}`,
    inputs: [
      { key: "parcel_area", label: "Parcel area", unit: areaUnit, bind: { from: "typed", value: area(env.parcelAreaMm2) }, basis: "Parcel outline" },
      {
        key: "footprint_area", label: "Buildable footprint", unit: areaUnit, bind: { from: "typed", value: area(env.footprintAreaMm2) },
        basis: env.footprint === null ? "not derived" : env.geometry === "approximate" ? "Each edge moved in by its setback, corners mitred (approximate)" : "Parcel cut by each edge's setback line",
      },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      {
        title: "Setback per edge",
        headers: ["Edge", "Role", "Length", "Setback", "Source", "Checked"],
        rows: env.edges.map((e) => [
          String(e.index), e.role ?? "—", fmt.length(e.lengthMm), e.setbackMm === null ? "—" : fmt.length(e.setbackMm),
          e.source ?? "not stated", e.setbackMm === null ? "—" : e.verified ? "verified" : "UNVERIFIED",
        ]),
      },
      { title: "Result", headers: ["Line", "Detail"], rows: resultRows },
    ],
    result: { key: "footprint_area", label: "Buildable footprint" },
    reads: [env.parcelId, ...(env.drawn ? [env.drawn.zoneId] : [])].map(asElementId),
  };
}

export const ZONING_ENVELOPE_SHEET: CalcSheetTemplateRow = {
  id: ZONING_ENVELOPE_SHEET_ID,
  label: "Zoning envelope",
  discipline: "civil",
  subjectKinds: ["zone"],
  additionalReads(_model, request) {
    // A setback drawn after a report was cached can become the parcel's match.
    const id = request.options?.drawnZoneId;
    return (el) => id !== undefined ? el.id === id : el.kind === "zone" && isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.setback);
  },
  build(model: ModelState, request) {
    if (!request.subjectId) return { refused: "Pick the parcel (a civil.parcel zone) this envelope is for." };
    const options = request.options?.display === "model" ? { ...request.options, display: unitSystemOf(model) } : request.options;
    const env = evaluateUncheckedZoningEnvelope(model, zoningEnvelopeInputFromSheet(request.subjectId, options), { complete: true, holdsAll: () => true });
    if ("refused" in env) return { refused: `Zoning envelope: ${env.refused}` };
    if (env.state === "blocked" && env.edges.length === 0) return { refused: `Zoning envelope: ${env.reasons.join(" ")}` };
    return zoningEnvelopeSheetSpec(env);
  },
};
