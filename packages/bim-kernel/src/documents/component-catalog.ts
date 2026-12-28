// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { convert, isUnitCode, UNITS, unitAllowed, type Kind, type UnitCode } from "@permitzip/bim-units";
import { canonicalBytes, CONTENT_DIGEST_RE, payloadDigest } from "../authorship/canonical";

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(CONTENT_DIGEST_RE);
const source = z.strictObject({ id: label, revision: label, digest, sourceLine: label });
const unitCode = z.custom<UnitCode>((value) => typeof value === "string" && isUnitCode(value));
const amount = z.strictObject({ value: z.number().finite(), unit: unitCode });

/** Generic in-house field names, never manufacturer's labels or inferred parts. */
export const COMPONENT_METRICS = {
  heating_output: { kind: "thermal_power", unit: "kW", operating: true },
  cooling_output: { kind: "thermal_power", unit: "kW", operating: true },
  real_power_input: { kind: "power_real", unit: "kW", operating: true },
  air_delivery: { kind: "flow_air", unit: "m3/s", operating: true },
  liquid_delivery: { kind: "flow_liquid", unit: "L/s", operating: true },
  pressure_drop: { kind: "pressure", unit: "Pa", operating: true },
  overall_length: { kind: "length", unit: "mm", operating: false },
  overall_width: { kind: "length", unit: "mm", operating: false },
  overall_height: { kind: "length", unit: "mm", operating: false },
  dry_mass: { kind: "mass", unit: "kg", operating: false },
} as const satisfies Record<string, { readonly kind: Kind; readonly unit: UnitCode; readonly operating: boolean }>;
export type ComponentMetric = keyof typeof COMPONENT_METRICS;
const metric = z.enum(Object.keys(COMPONENT_METRICS) as ComponentMetric[]);
const mode = z.enum(["heating", "cooling", "delivery", "standby", "dimensions"]);
const installation = z.strictObject({
  environment: z.enum(["interior", "exterior", "sheltered_exterior"]),
  orientation: z.enum(["horizontal", "vertical"]),
  mounting: z.enum(["freestanding", "surface_mounted", "suspended", "inline"]),
});
export const componentConditionsSchema = z.strictObject({
  mode, ambient: amount.nullable(), inletTemperature: amount.nullable(), pressure: amount.nullable(), installation: installation.optional(),
});
const conditions = componentConditionsSchema;
const bounds = z.strictObject({ lower: amount, upper: amount });
const testedExtent = z.strictObject({ ambient: bounds.optional(), inletTemperature: bounds.optional(), pressure: bounds.optional() });
const range = z.strictObject({ unit: unitCode, minimum: z.number().finite().nullable(), typical: z.number().finite().nullable(), maximum: z.number().finite().nullable() });
const claim = z.strictObject({
  id: label, metric, basis: z.enum(["nameplate", "design", "test"]), conditions, range, source,
  testedExtent: testedExtent.optional(), uncertainty: amount.optional(),
});
const catalogSchema = z.strictObject({
  format: z.literal("mutiny-component-catalog/v1"), id: label, revision: label,
  variants: z.array(z.strictObject({ id: label, componentId: label, modelVariant: label,
    family: z.enum(["air_treatment", "heat_provider", "circulation", "storage", "other"]),
    ratings: z.array(claim).min(1).max(80),
  })).min(1).max(120),
});
const querySchema = z.strictObject({
  variantId: label, metrics: z.array(metric).min(1).max(14), conditions, purpose: z.enum(["design_comparison", "nameplate_lookup"]),
});
export type ComponentCatalog = z.input<typeof catalogSchema>;
export type PinnedComponentCatalog = { readonly catalog: ComponentCatalog; readonly digest: string };
export type ComponentRatingQuery = z.input<typeof querySchema>;
const hash = (value: object) => payloadDigest(canonicalBytes(value));

function inUnit(value: number, unit: UnitCode, kind: Kind, target: UnitCode): number {
  if (!unitAllowed(kind, unit)) throw new Error(`The unit ${unit} does not match the catalog quantity ${kind}.`);
  let converted = convert(value, unit, target);
  if (unit !== target) {
    const from = UNITS[unit], to = UNITS[target];
    const scale = from.factor / to.factor;
    const places = Math.round(Math.log10(scale));
    // Shift the decimal exponent for exact powers of ten. Multiplication and
    // even its inverse can move an inclusive boundary by one floating-point step.
    if (from.offset === to.offset && scale === 10 ** places) {
      const [coefficient, exponent] = value.toExponential().split("e");
      converted = Number(`${coefficient}e${Number(exponent) + places}`);
    } else if (Math.abs(converted) >= 1e6) {
      // For other scales, shorten only when the original measurement is recovered exactly.
      const shorter = Number(converted.toPrecision(15));
      if (convert(shorter, target, unit) === value) converted = shorter;
    }
  }
  if (!Number.isFinite(converted) || Math.abs(converted) > 1e12) throw new Error("A catalog quantity is outside the supported numeric range.");
  // At seven integer digits, nine decimal places exceed the 15 reliable
  // digits of a double. Preserve adjacent values instead of rounding them together.
  return Math.abs(converted) >= 1e6 ? converted : Math.round(converted * 1e9) / 1e9;
}

function normalizedConditions(input: z.infer<typeof conditions>) {
  const temp = (value: z.infer<typeof amount> | null) => {
    if (!value) return null;
    const K = inUnit(value.value, value.unit, "temperature", "K");
    if (K < 0) throw new Error("Catalog temperature is below absolute zero.");
    return K;
  };
  const pressurePa = input.pressure && inUnit(input.pressure.value, input.pressure.unit, "pressure", "Pa");
  if (pressurePa !== null && pressurePa < 0) throw new Error("Catalog condition pressure cannot be negative.");
  return { mode: input.mode, ambientK: temp(input.ambient), inletK: temp(input.inletTemperature), pressurePa, installation: input.installation ?? null };
}

function normalizedRating(input: z.infer<typeof claim>) {
  const { kind, unit } = COMPONENT_METRICS[input.metric];
  const convertBound = (value: number | null) => value === null ? null : inUnit(value, input.range.unit, kind, unit);
  const values = { minimum: convertBound(input.range.minimum), typical: convertBound(input.range.typical), maximum: convertBound(input.range.maximum) };
  const defined = [values.minimum, values.typical, values.maximum].filter((v): v is number => v !== null);
  const outOfOrder = defined.some((value, i) => {
    const previous = defined[i - 1];
    return value < 0 || (previous !== undefined && value < previous);
  });
  if (!defined.length || outOfOrder) {
    throw new Error(`Catalog claim ${input.id} needs one or more non-negative bounds in minimum, typical, maximum order.`);
  }
  const at = normalizedConditions(input.conditions);
  const normalizeBounds = (limits: z.infer<typeof bounds> | undefined, point: number | null, kind: Kind, unit: UnitCode) => {
    if (!limits) return null;
    const lower = inUnit(limits.lower.value, limits.lower.unit, kind, unit);
    const upper = inUnit(limits.upper.value, limits.upper.unit, kind, unit);
    if (lower < 0 || lower > upper || point === null || point < lower || point > upper) {
      throw new Error("A tested extent needs ordered physical bounds enclosing the reported sample.");
    }
    return { lower, upper };
  };
  if (input.testedExtent && (input.basis !== "test" || !COMPONENT_METRICS[input.metric].operating ||
    (!input.testedExtent.ambient && !input.testedExtent.inletTemperature && !input.testedExtent.pressure))) {
    throw new Error("Give a tested extent only for an operating metric with an explicit tested sample and bounds.");
  }
  if (input.uncertainty && (input.basis === "nameplate" || input.uncertainty.value < 0)) {
    throw new Error("Give a non-negative absolute uncertainty only for measured or design evidence.");
  }
  const extent = input.testedExtent ? {
    ambientK: normalizeBounds(input.testedExtent.ambient, at.ambientK, "temperature", "K"),
    inletK: normalizeBounds(input.testedExtent.inletTemperature, at.inletK, "temperature", "K"),
    pressurePa: normalizeBounds(input.testedExtent.pressure, at.pressurePa, "pressure", "Pa"),
  } : null;
  const uncertainty = input.uncertainty ? { value: inUnit(input.uncertainty.value, input.uncertainty.unit, kind, unit), unit } : null;
  return { id: input.id, metric: input.metric, basis: input.basis, conditions: at, range: { ...values, unit }, source: input.source, extent, uncertainty };
}

function validated(input: ComponentCatalog) {
  const catalog = catalogSchema.parse(input);
  const variants = new Set<string>(), claims = new Set<string>();
  for (const variant of catalog.variants) {
    if (variants.has(variant.id)) throw new Error("A catalog variant ID was repeated.");
    variants.add(variant.id);
    for (const rating of variant.ratings) {
      if (claims.has(rating.id)) throw new Error("A catalog claim ID was repeated.");
      claims.add(rating.id);
      normalizedRating(rating);
    }
  }
  if (claims.size > 500) throw new Error("Open at most 500 claims in one component catalog.");
  return catalog;
}

/** Pin declared technical inputs without validating the manufacturer or its certification. */
export function componentCatalogDigest(input: ComponentCatalog): string {
  return hash(validated(input));
}

function conditionComplete(metric: ComponentMetric, context: ReturnType<typeof normalizedConditions>): boolean {
  if (!COMPONENT_METRICS[metric].operating) return context.mode === "dimensions";
  if (context.mode === "dimensions" || context.ambientK === null) return false;
  if (metric === "heating_output") return context.mode === "heating";
  if (metric === "cooling_output") return context.mode === "cooling";
  return !["air_delivery", "liquid_delivery", "pressure_drop"].includes(metric) || context.pressurePa !== null;
}

function conditionExtent(rating: ReturnType<typeof normalizedRating>, context: ReturnType<typeof normalizedConditions>) {
  if (!rating.extent || rating.conditions.mode !== context.mode ||
    hash({ installation: rating.conditions.installation }) !== hash({ installation: context.installation })) return null;
  let outside = false;
  for (const axis of ["ambientK", "inletK", "pressurePa"] as const) {
    const bounds = rating.extent[axis], value = context[axis];
    if (!bounds) {
      if (rating.conditions[axis] !== value) return null;
    } else {
      if (value === null) return null;
      outside ||= value < bounds.lower || value > bounds.upper;
    }
  }
  return outside ? "outside" as const : "inside" as const;
}

/** Find exact comparable evidence; a nameplate rating remains a separate reference. */
export function reviewComponentRatings(input: PinnedComponentCatalog, request: unknown) {
  const catalog = validated(input.catalog);
  if (hash(catalog) !== input.digest) throw new Error("The catalog differs from the exact retained revision.");
  const query = querySchema.parse(request), context = normalizedConditions(query.conditions);
  if (new Set(query.metrics).size !== query.metrics.length) throw new Error("Name each requested catalog metric only once.");
  const variant = catalog.variants.find((row) => row.id === query.variantId);
  if (!variant) throw new Error("Use an exact retained catalog variant ID.");
  const ratings = variant.ratings.map(normalizedRating);
  const fields = [...query.metrics].sort().map((metricId) => {
    const known = ratings.filter((rating) => rating.metric === metricId);
    const exact = known.filter((rating) => hash(rating.conditions) === hash(context));
    const candidates = exact.filter((rating) => query.purpose === "design_comparison" ? rating.basis !== "nameplate" : rating.basis === "nameplate");
    const [candidate] = candidates;
    const rangeCount = new Set(candidates.map((rating) => hash(rating.range))).size;
    const designCandidates = known.filter((rating) => rating.basis !== "nameplate");
    const coverage = designCandidates.flatMap((rating) => {
      const match = conditionExtent(rating, context);
      return match && !exact.includes(rating) ? [{ id: rating.id, match, source: rating.source, extent: rating.extent,
        sample: rating.conditions, range: rating.range, uncertainty: rating.uncertainty }] : [];
    });
    const installationDiffers = designCandidates.some((rating) => rating.conditions.mode === context.mode &&
      rating.conditions.ambientK === context.ambientK && rating.conditions.inletK === context.inletK &&
      rating.conditions.pressurePa === context.pressurePa &&
      hash({ installation: rating.conditions.installation }) !== hash({ installation: context.installation }));
    const absentExact = query.purpose === "design_comparison" && coverage.some((row) => row.match === "inside") ? "inside_extent_without_sample"
      : query.purpose === "design_comparison" && coverage.length > 0 && coverage.length === designCandidates.length ? "outside_tested_extent"
      : query.purpose === "design_comparison" && installationDiffers ? "installation_differs" : "conditions_differ";
    const status = !known.length ? "missing" : query.purpose === "design_comparison" && !conditionComplete(metricId, context) ? "conditions_required"
      : !exact.length ? absentExact : !candidate ? "other_basis_only" : rangeCount > 1 ? "conflicting" : "comparable";
    return { metric: metricId, status, range: status === "comparable" && candidate ? candidate.range : null,
      evidence: exact.map(({ id, basis, source, range, uncertainty, extent }) => ({ id, basis, source, range, uncertainty, extent })),
      coverage: query.purpose === "design_comparison" ? coverage : [], otherConditions: known.length - exact.length };
  });
  const body = {
    format: "mutiny-component-rating-review/v1" as const, catalog: { id: catalog.id, revision: catalog.revision, digest: input.digest },
    variant: { id: variant.id, componentId: variant.componentId, modelVariant: variant.modelVariant, family: variant.family },
    purpose: query.purpose, conditions: context, fields,
    limits: ["Comparable means recorded at the same requested conditions and evidence basis. It is not a suitable design, interpolation, or approved certification.",
      "A tested extent shows coverage only. No value is inferred between samples or outside the reported extent.",
      "Nameplate values are reference evidence, not design performance."],
  };
  return { ...body, receiptId: hash(body) };
}
export type ComponentRatingReview = ReturnType<typeof reviewComponentRatings>;
