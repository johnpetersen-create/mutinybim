/** @jest-environment node */
import { MAX_SITE_MASSING } from "../src/site";
import {
  ingestSiteMassingGeoJson,
  isFetchedSiteMassingId,
  isSiteContextPreviewOnly,
  mergeSiteMassing,
  prepareSiteMassingImport,
} from "../src/site-context-ingestion";

const origin = { latitudeDeg: 40, longitudeDeg: -74 };
const ring = (x: number) => [[x, 40], [x + 0.0001, 40], [x, 40.0001], [x, 40]];
const feature = (id: string | number | undefined, x = -74) => ({
  type: "Feature",
  id,
  geometry: { type: "Polygon", coordinates: [ring(x)] },
});
const one = (id: string | number | undefined, x?: number) => ingestSiteMassingGeoJson(feature(id, x), origin)[0]!;

const multi = (id: string | number, parts: number) => ({
  type: "Feature",
  id,
  geometry: { type: "MultiPolygon", coordinates: Array.from({ length: parts }, (_, i) => [ring(-74 + i * 0.002)]) },
});

describe("site massing identity", () => {
  it("updates existing slots, appends new footprints in source order and leaves duplicates visible for validation", () => {
    const a = one("annex");
    const b = one("hall");
    const c = one("studio");
    const d = one("garage");
    const updated = { ...a, heightMm: 12_000 };
    expect(mergeSiteMassing([a, b], [a])).toEqual([a, b]);
    expect(mergeSiteMassing([a, b], [d, updated, c])).toEqual([updated, b, d, c]);
    expect(mergeSiteMassing([a, b], [a, updated])).toEqual([a, b, updated]);
  });

  it("keeps only explicit provider imports in the replaceable namespace even for long keys", () => {
    for (const input of [feature("way/42"), feature(undefined), feature("x".repeat(150)), multi("x".repeat(150), 2)]) {
      const manual = prepareSiteMassingImport(input, origin);
      const fetched = prepareSiteMassingImport(input, origin, { source: "fetch" });
      expect(fetched.massing).toHaveLength(manual.massing.length);
      expect(fetched.massing.every((m) => isFetchedSiteMassingId(m.id) && m.id.length <= 120)).toBe(true);
      const combined = mergeSiteMassing(manual.massing, fetched.massing, fetched.sources);
      expect(combined.filter((m) => !isFetchedSiteMassingId(m.id))).toEqual(manual.massing);
      expect(combined.filter((m) => isFetchedSiteMassingId(m.id))).toEqual(fetched.massing);
    }
    expect(isFetchedSiteMassingId("fetch:foo")).toBe(false);
    expect(() => prepareSiteMassingImport(feature("a"), origin, { idPrefix: "ctx-mass:fetch:v1:custom" })).toThrow(/reserved/);
  });

  it("keeps synthetic, mixed and malformed provider metadata preview-only", () => {
    expect(isSiteContextPreviewOnly({})).toBe(false);
    expect(isSiteContextPreviewOnly({ previewOnly: false, provider: "osm-overpass" })).toBe(false);
    expect(isSiteContextPreviewOnly({ previewOnly: true })).toBe(true);
    expect(isSiteContextPreviewOnly({ previewOnly: false, provider: "osm-overpass+local-synthetic" })).toBe(true);
    expect(isSiteContextPreviewOnly({ previewOnly: "false" })).toBe(true);
    expect(isSiteContextPreviewOnly({ provider: 123 })).toBe(true);
  });

  it("counts new slots after merging, with room for replacements at the MAX_SITE_MASSING limit", () => {
    const baseCount = MAX_SITE_MASSING - 6;
    const saved = Array.from({ length: baseCount }, (_, i) => one(`existing${i}`));
    const incoming = Array.from({ length: 7 }, (_, i) => one(`new${i}`));
    const updated = { ...saved[0]!, heightMm: 17_000 };
    const full = mergeSiteMassing(saved, [updated, ...incoming.slice(0, 6)]);
    expect(full).toEqual([updated, ...saved.slice(1), ...incoming.slice(0, 6)]);
    expect(mergeSiteMassing(full, [saved[0]!])).toEqual([...saved, ...incoming.slice(0, 6)]);
    expect(() => mergeSiteMassing(saved, [updated, ...incoming])).toThrow(new RegExp(`${MAX_SITE_MASSING}.*6 new footprints`));
    expect(() => mergeSiteMassing(full, [incoming[6]!])).toThrow(new RegExp(`${MAX_SITE_MASSING}.*0 new footprints`));
    expect(saved).toHaveLength(baseCount);
    expect(saved[0]!.heightMm).toBe(9000);
  });

  it("keeps the original anonymous key despite duplicate coordinates, including at the seam", () => {
    const [a, b, c] = ring(-74);
    const key = one(undefined).id;
    expect(key).toBe("ctx-mass-ring:cc58b8cd9b1d97c93a2073b8f3eafb5f751a7129317aaf91521c2b5453aae5b0");
    const input = { type: "Polygon", coordinates: [[b, b, c, c, a, b, b]] };
    expect(ingestSiteMassingGeoJson(input, origin)[0]!.id).toBe(key);
  });

  it("uses the full cyclic order to break ties at repeated nonadjacent vertices", () => {
    const a = [-74, 40];
    const points = [a, [-74.001, 40], [-74.001, 40.001], a, [-74.002, 40.001], [-74.002, 40]];
    const keys = new Set<string>();
    for (const order of [points, [...points].reverse()]) {
      for (let i = 0; i < order.length; i++) {
        const rotated = [...order.slice(i), ...order.slice(0, i), order[i]];
        const input = { type: "Polygon", coordinates: [rotated] };
        keys.add(ingestSiteMassingGeoJson(input, origin)[0]!.id);
      }
    }
    expect(keys.size).toBe(1);
  });

  it("accepts changed manual buildings and parts only in slots with unambiguous identity", () => {
    const manual = (input: unknown) => prepareSiteMassingImport(input, origin, { source: "manual" });
    expect(manual(feature("annex")).massing[0]!.id).toBe("ctx-mass-annex");
    expect(manual(feature("example-annex")).massing[0]!.id).toBe("ctx-mass:manual:v1:example-annex");
    for (const input of [feature("building-a"), feature("way/42"), multi("campus", 2)]) {
      const { massing, sources } = manual(input);
      const changed = massing.map((item) => ({ ...item, heightMm: 12_000 }));
      expect(mergeSiteMassing(massing, changed, sources)).toEqual(changed);
      const legacy = ingestSiteMassingGeoJson(input, origin);
      expect(() => mergeSiteMassing(legacy, changed, sources)).toThrow(/ambiguous legacy/i);
    }
    const pair = manual(multi("campus", 2));
    const single = manual(feature("campus"));
    expect(() => mergeSiteMassing(pair.massing, single.massing, single.sources)).toThrow(/unmatched footprint/);
    expect(() => mergeSiteMassing(single.massing, pair.massing, pair.sources)).toThrow(/unmatched footprint/);
  });

  it("refuses changed legacy aliases while permitting identical replays and unambiguous changes", () => {
    for (const input of [feature("building-a"), multi("campus", 2)]) {
      const { massing, sources } = prepareSiteMassingImport(input, origin);
      const saved = [{ ...massing[0]!, heightMm: 12_000 }];
      expect(() => mergeSiteMassing(saved, massing, sources)).toThrow(/ambiguous legacy/i);
      expect(mergeSiteMassing(massing, massing, sources)).toEqual(massing);
    }
    const original = one("annex");
    expect(mergeSiteMassing([original], [one("annex", -73.99)])).toEqual([one("annex", -73.99)]);
  });

  it("keeps independent anonymous imports and identifies the same WGS84 ring across reordering and reprojection", () => {
    const a = one(undefined);
    const b = one(undefined, -73.998);
    expect(mergeSiteMassing([a], [b])).toEqual([a, b]);
    const reimport = ingestSiteMassingGeoJson([feature(undefined, -73.998), feature(undefined)], {
      ...origin, trueNorthDeg: 30, basePointMm: { x: 12_000, y: 300 },
    });
    expect(reimport.map((m) => m.id)).toEqual([a.id, b.id]);
    expect(mergeSiteMassing([a, b], reimport)).toEqual(reimport);
    const [p, q, r] = ring(-74);
    const reversed = ingestSiteMassingGeoJson({ type: "Polygon", coordinates: [[q, p, r, q]] }, origin);
    expect(reversed[0]!.id).toBe(a.id);
    expect(a.id).not.toBe("ctx-mass-1");
  });

  it("separates lossy string aliases, numeric ids, anonymous ids and provider lookalikes", () => {
    const ids = ["building/a", "building:a", "building-a", 1, "1", undefined, "way/42", "way-42", "a".repeat(150)];
    const items = ids.map((id) => one(id));
    expect(new Set(items.map((m) => m.id)).size).toBe(items.length);
    expect(items.every((m) => m.id.length <= 120)).toBe(true);
    const legacy = { ...one("old"), id: "ctx-mass-1" };
    expect(mergeSiteMassing([legacy], items)).toEqual([legacy, ...items]);
    const moved = one("building/a", -73.999);
    expect(mergeSiteMassing(items, [moved])).toEqual([moved, ...items.slice(1)]);
  });

  it.each(["campus", "way/42", "building/a", 12, "x".repeat(150)])("refuses single/multipart ambiguity for %s", (id) => {
    const single = prepareSiteMassingImport(feature(id), origin);
    const pair = prepareSiteMassingImport(multi(id, 2), origin);
    const three = prepareSiteMassingImport(multi(id, 3), origin);
    expect(() => mergeSiteMassing(three.massing, pair.massing, pair.sources)).toThrow(/unmatched footprint/);
    expect(() => mergeSiteMassing(pair.massing, single.massing, single.sources)).toThrow(/unmatched footprint/);
    expect(() => mergeSiteMassing(single.massing, pair.massing, pair.sources)).toThrow(/unmatched footprint/);
    expect(mergeSiteMassing(pair.massing, pair.massing, pair.sources)).toEqual(pair.massing);
  });

  it("refuses conflicting geometry counts for the same source before the first merge", () => {
    const input = prepareSiteMassingImport([feature("campus"), multi("campus", 2)], origin);
    expect(() => mergeSiteMassing([], input.massing, input.sources)).toThrow(/conflicting part counts/);
  });

  it("keeps long single ids stable and detects even a sparse saved multipart suffix", () => {
    const id = "x".repeat(150);
    const single = prepareSiteMassingImport(feature(id), origin);
    expect(single.massing[0]!.id).toBe("ctx-mass-long:d88adf42ba18a9886ed87ce1712f0275883b3e2e5ea7ff873b430bb61617dfac");
    const partial = prepareSiteMassingImport(multi(id, 3), origin, { excludeRadiusMm: 250_000 });
    expect(partial.massing.map((m) => m.id)).toEqual([`${single.massing[0]!.id}-3`]);
    expect(() => mergeSiteMassing(partial.massing, single.massing, single.sources)).toThrow(/unmatched footprint/);
  });

  it("distinguishes a removed part from radius filtering or truncation", () => {
    const input = multi("campus", 3);
    const saved = ingestSiteMassingGeoJson(input, origin);
    const smaller = prepareSiteMassingImport(multi("campus", 2), origin);
    expect(() => mergeSiteMassing(saved, smaller.massing, smaller.sources)).toThrow(/campus-3/);
    for (const options of [{ maxFootprints: 1 }, { excludeRadiusMm: 20_000 }]) {
      const subset = prepareSiteMassingImport(input, origin, options);
      expect(subset.massing.length).toBeLessThan(3);
      expect(mergeSiteMassing(saved, subset.massing, subset.sources)).toEqual(saved);
    }
  });

  it("never groups anonymous rings, legacy numbers or provider lookalikes by suffix", () => {
    const existing = [one(undefined), { ...one("old"), id: "ctx-mass-1" }, one("way/42"), one("campus-1")];
    const addition = prepareSiteMassingImport([feature("campus"), feature("way"), feature(1)], origin);
    expect(mergeSiteMassing(existing, addition.massing, addition.sources)).toEqual([...existing, ...addition.massing]);
  });

  it("retains established OSM and multipart ids without aliasing single-feature suffixes", () => {
    expect(one("way/42").id).toBe("ctx-mass-way-42");
    expect(one("relation/42").id).toBe("ctx-mass-relation-42");
    expect(one("annex").id).toBe("ctx-mass-annex");
    const campus = ingestSiteMassingGeoJson({
      type: "Feature",
      id: "campus",
      geometry: { type: "MultiPolygon", coordinates: [[ring(-74)], [ring(-73.998)]] },
    }, origin);
    expect(campus.map((m) => m.id)).toEqual(["ctx-mass-campus-1", "ctx-mass-campus-2"]);
    expect(mergeSiteMassing(campus, [one("campus-1")])).toHaveLength(3);
  });
});
