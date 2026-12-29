/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";
import { componentCatalogDigest, openComponentCatalog, reviewComponentRatings, type ComponentCatalog, type ComponentRatingQuery } from "../src/documents/component-catalog";

const source = { id: "synthetic-tests", revision: "01", digest: "sha256:" + "a".repeat(64), sourceLine: "Example!6" };
const conditions = { mode: "heating", ambient: { value: 7, unit: "degC" }, inletTemperature: null, pressure: null } as const;
const heat = { id: "retained-test", metric: "heating_output", basis: "test", conditions, source,
  range: { unit: "W", minimum: 8000, typical: 9000, maximum: 10000 } } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "synth", revision: "03", variants: [
  { id: "small-variant", componentId: "model-series", modelVariant: "small", family: "heat_provider", ratings: [
    heat,
    { ...heat, id: "cool-range", conditions: { ...conditions, ambient: { value: -7, unit: "degC" } },
      range: { unit: "kW", minimum: 5, typical: 6, maximum: 7 } },
    { ...heat, id: "nameplate", metric: "real_power_input", basis: "nameplate", range: { unit: "kW", minimum: null, typical: 4, maximum: null } },
  ] },
  { id: "large-variant", componentId: "model-series", modelVariant: "large", family: "heat_provider", ratings: [
    { ...heat, id: "large-test", range: { ...heat.range, minimum: 18000, typical: 19000, maximum: 20000 } },
  ] },
] };
const q: ComponentRatingQuery = { variantId: "small-variant", conditions, purpose: "design_comparison", metrics: ["heating_output", "real_power_input"] };
const pin = (row = catalog) => ({ catalog: row, digest: componentCatalogDigest(row) });

test("membership and evidence come from one pinned snapshot even if the caller edits its copy", () => {
  const copy = structuredClone(catalog);
  const reader = openComponentCatalog(pin(copy));
  const expected = reviewComponentRatings(pin(), q);
  const first = reader.review(q);
  expect(first).toEqual(expected);
  first.fields[0]!.evidence[0]!.source.sourceLine = "Changed";
  copy.variants.length = 0;
  expect(reader.hasVariant(q.variantId)).toBe(true);
  expect(reader.hasVariant("missing")).toBe(false);
  expect(reader.review(q)).toEqual(expected);
});

test("preserves supported source digests and rejects malformed or unsupported identifiers", () => {
  const withDigest = (digest: string) => pin({
    ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [{ ...heat, source: { ...source, digest } }] }],
  });
  for (const digest of ["sha384:" + "a".repeat(96), "sha512:" + "b".repeat(128)]) {
    const result = reviewComponentRatings(withDigest(digest), q);
    expect(result.fields[0]?.evidence[0]?.source.digest).toBe(digest);
    expect(result.receiptId).toMatch(/^sha256:[a-f0-9]{64}$/);
  }
  expect(() => withDigest("sha384:" + "a".repeat(64))).toThrow();
  expect(() => withDigest("sha1:" + "b".repeat(40))).toThrow();
});

test("normalizes typed bounds and exact conditions without treating nameplate input as design performance", () => {
  const found = reviewComponentRatings(pin(), q);
  expect(found).toMatchObject({ variant: { id: "small-variant" }, conditions: { ambientK: 280.15 }, fields: [
    { metric: "heating_output", status: "comparable", range: { unit: "kW", minimum: 8, typical: 9, maximum: 10 }, otherConditions: 1 },
    { metric: "real_power_input", status: "other_basis_only", range: null, evidence: [{ id: "nameplate", basis: "nameplate" }] },
  ] });
  const equivalent = reviewComponentRatings(pin(), { ...q, conditions: { ...conditions, ambient: { value: 44.6, unit: "degF" } } });
  expect(equivalent.receiptId).toBe(found.receiptId);
  expect(reviewComponentRatings(pin(), { ...q, variantId: "large-variant" }).fields[0]?.range?.typical).toBe(19);
  expect(reviewComponentRatings(pin(), { ...q, purpose: "nameplate_lookup" }).fields[1]).toMatchObject({ status: "comparable", range: { minimum: null, typical: 4, maximum: null } });
  expect(reviewComponentRatings(pin(), { ...q, conditions: { ...conditions, ambient: { value: 0, unit: "degC" } } }).fields[0]?.status).toBe("conditions_differ");
  expect(reviewComponentRatings(pin(), { ...q, conditions: { ...conditions, ambient: null } }).fields[0]?.status).toBe("conditions_required");
});

test.each([
  [8.2, "MPa", 8200000],
  [4.1943044, "MPa", 4194304.4],
  [4.1943049, "MPa", 4194304.9],
  [4.194304400000001, "MPa", 4194304.400000001],
  [4.194304399999999, "MPa", 4194304.399999999],
  [convert(7200000, "Pa", "psi"), "psi", 7200000],
] as const)("matches %s %s and %s Pa at the sample and inclusive extent boundaries", (value, unit, pa) => {
  const pressure = { value, unit };
  const point = { value: pa, unit: "Pa" } as const;
  const sample = { ...heat, conditions: { ...conditions, pressure } };
  const review = (value: number) => ({ ...q, conditions: { ...conditions, pressure: { ...point, value } } });
  const local = pin({ ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [sample] }] });
  const expected = reviewComponentRatings(local, { ...q, conditions: sample.conditions });
  const equivalent = reviewComponentRatings(local, review(point.value));
  expect(equivalent.fields[0]).toMatchObject({ status: "comparable", range: { typical: 9 } });
  expect(equivalent.receiptId).toBe(expected.receiptId);
  expect(reviewComponentRatings(local, review(point.value + 1)).fields[0]?.status).toBe("conditions_differ");

  expect(equivalent.conditions.pressurePa).toBe(pa);
  for (const step of [-1, 1]) {
    const adjacent = { unit, value: value + step * value * Number.EPSILON };
    expect(reviewComponentRatings(local, { ...q, conditions: { ...conditions, pressure: adjacent } }).fields[0]?.status).toBe("conditions_differ");
  }
  const bounded = { ...sample, testedExtent: { pressure: { lower: point, upper: pressure } } };
  const withExtent = pin({ ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [bounded] }] });
  expect(reviewComponentRatings(withExtent, review(point.value)).fields[0]?.status).toBe("comparable");
  const higher = { ...sample, conditions: { ...conditions, pressure: { ...point, value: pa + 1 } },
    testedExtent: { pressure: { lower: point, upper: { ...point, value: pa + 2 } } } };
  const above = pin({ ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [higher] }] });
  expect(reviewComponentRatings(above, { ...q, conditions: sample.conditions }).fields[0]).toMatchObject({
    status: "inside_extent_without_sample", range: null,
  });
  for (const nearby of [pa - 1e-9, pa + 1e-9]) {
    expect(reviewComponentRatings(local, review(nearby)).fields[0]?.status).toBe("conditions_differ");
    expect(reviewComponentRatings(withExtent, review(nearby)).fields[0]?.status).toBe("outside_tested_extent");
  }
});

test("normalizes equivalent ranges and uncertainty while retaining a distinct nearby measurement", () => {
  const first = { ...heat, metric: "pressure_drop", conditions: { ...conditions, pressure: { value: 1, unit: "bar" } },
    range: { unit: "MPa", minimum: null, typical: 4.1943044, maximum: null }, uncertainty: { value: 4.1943049, unit: "kPa" } } as const;
  const review = (typical: number) => {
    const second = { ...first, id: "other-source", range: { ...first.range, unit: "Pa", typical } } as const;
    const local = pin({ ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [first, second] }] });
    return reviewComponentRatings(local, { ...q, conditions: first.conditions, metrics: [first.metric] }).fields[0];
  };
  const equivalent = review(4194304.4);
  expect(equivalent).toMatchObject({ status: "comparable", range: { typical: 4194304.4, unit: "Pa" } });
  expect(equivalent?.evidence[0]?.uncertainty).toEqual({ value: 4194.3049, unit: "Pa" });
  expect(review(4194304.400000001)).toMatchObject({ status: "conflicting", range: null });
});

test("refuses conflicting same-condition claims, wrong units, unordered ranges and stale sources", () => {
  const change = (ratings: ComponentCatalog["variants"][number]["ratings"]): ComponentCatalog =>
    ({ ...catalog, variants: [{ ...catalog.variants[0]!, ratings }, catalog.variants[1]!] });
  expect(reviewComponentRatings(pin(change([heat, { ...heat, id: "conflicting", basis: "design", range: { ...heat.range, maximum: 12000 } }])), q).fields[0])
    .toMatchObject({ status: "conflicting", range: null, evidence: [{ id: "retained-test" }, { id: "conflicting" }] });
  expect(() => pin(change([{ ...heat, range: { ...heat.range, unit: "VA" } }]))).toThrow("does not match");
  expect(() => pin(change([{ ...heat, range: { ...heat.range, typical: 12 } }]))).toThrow("minimum, typical, maximum order");
  expect(() => pin(change([{ ...heat, conditions: { ...conditions, ambient: { value: -1, unit: "K" } } }]))).toThrow("absolute zero");
  expect(() => reviewComponentRatings({ ...pin(), catalog: { ...catalog, revision: "stale" } }, q)).toThrow("exact retained revision");
  expect(() => reviewComponentRatings(pin(), { ...q, variantId: "guessed" })).toThrow("exact retained catalog variant");
});

test("reports the tested extent and uncertainty without estimating an unsampled point", () => {
  const installation = { environment: "exterior", orientation: "horizontal", mounting: "freestanding" } as const;
  const installed = { ...conditions, installation, pressure: { value: 100, unit: "Pa" } } as const;
  const measured = { ...heat, conditions: installed, uncertainty: { value: 250, unit: "W" },
    testedExtent: {
      ambient: { lower: { value: 19.4, unit: "degF" }, upper: { value: 12, unit: "degC" } },
      pressure: { lower: { value: 70, unit: "Pa" }, upper: { value: 200, unit: "Pa" } },
    },
  } as const;
  const local: ComponentCatalog = { ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [measured] }] };
  const reviewed = (queryConditions: ComponentRatingQuery["conditions"]) =>
    reviewComponentRatings(pin(local), { ...q, conditions: queryConditions, metrics: ["heating_output"] }).fields[0];
  expect(reviewed(installed)).toMatchObject({ status: "comparable", range: { typical: 9, unit: "kW" }, evidence: [
    { uncertainty: { value: 0.25, unit: "kW" }, extent: { ambientK: { lower: 266.15, upper: 285.15 }, pressurePa: { lower: 70, upper: 200 } } },
  ] });
  expect(reviewed({ ...installed, ambient: { value: -7, unit: "degC" } })).toMatchObject({
    status: "inside_extent_without_sample", range: null, coverage: [{ id: measured.id, match: "inside", range: { typical: 9 } }],
  });
  expect(reviewed({ ...installed, ambient: { value: -8, unit: "degC" } })).toMatchObject({
    status: "outside_tested_extent", range: null, coverage: [{ match: "outside", source }],
  });
  expect(reviewed({ ...installed, pressure: { value: 201, unit: "Pa" } })).toMatchObject({ status: "outside_tested_extent", range: null });
  expect(reviewed({ ...installed, installation: { ...installation, orientation: "vertical" } })).toMatchObject({ status: "installation_differs", range: null, coverage: [] });
  expect(reviewed({ ...installed, installation: undefined })).toMatchObject({ status: "installation_differs", range: null });
  expect(reviewed({ ...installed, pressure: null })).toMatchObject({ status: "conditions_differ", range: null });
});

test("keeps conflicting ranges, their actual source rows and distinct uncertainty available to review", () => {
  const second = { ...heat, id: "second-lab", source: { ...source, sourceLine: "Other lab!9" },
    range: { ...heat.range, maximum: 11000 }, uncertainty: { value: 2, unit: "kW" } } as const;
  const first = { ...heat, uncertainty: { value: 100, unit: "W" } } as const;
  const local: ComponentCatalog = { ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [first, second] }] };
  const row = reviewComponentRatings(pin(local), q).fields[0];
  expect(row).toMatchObject({ status: "conflicting", range: null, evidence: [
    { id: first.id, source, range: { maximum: 10 }, uncertainty: { value: 0.1 } },
    { id: second.id, source: second.source, range: { maximum: 11 }, uncertainty: { value: 2 } },
  ] });
});

test("rejects invalid advertised extent and refuses to attach uncertainty to nameplate evidence", () => {
  const check = (rating: ComponentCatalog["variants"][number]["ratings"][number]) =>
    pin({ ...catalog, variants: [{ ...catalog.variants[0]!, ratings: [rating] }] });
  expect(() => check({ ...heat, testedExtent: { ambient: { lower: { value: -8, unit: "degC" }, upper: { value: 0, unit: "degC" } } } }))
    .toThrow("enclosing the reported sample");
  expect(() => check({ ...heat, testedExtent: { pressure: { lower: { value: 10, unit: "Pa" }, upper: { value: 100, unit: "Pa" } } } }))
    .toThrow("enclosing the reported sample");
  expect(() => check({ ...heat, basis: "design", testedExtent: { ambient: { lower: { value: 7, unit: "degC" }, upper: { value: 7, unit: "degC" } } } }))
    .toThrow("only for an operating metric");
  expect(() => check({ ...heat, basis: "nameplate", uncertainty: { value: 500, unit: "W" } })).toThrow("measured or design");
  expect(() => check({ ...heat, uncertainty: { value: 200, unit: "VA" } })).toThrow("does not match");
});
