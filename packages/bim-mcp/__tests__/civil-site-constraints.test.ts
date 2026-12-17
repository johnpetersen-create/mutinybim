/**
 * @jest-environment node
 *
 * Play the synthetic authoring script through the real local tools before
 * checking exact persisted evidence with the independent review pass.
 */
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { canonicalBytes, type BimElement, type ModelState, type SiteElement, type Zone } from "@permitzip/bim-kernel";
import { CIVIL_SITE_CONSTRAINTS_READ, CIVIL_SITE_EVIDENCE_PINS_READ } from "@permitzip/bim-pack-civil";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample } from "../src/examples";

let model: ModelState;

const basis = "Synthetic checked criteria rev 1";
const ft = (x: number) => x * 304.8;
const xyz = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const input = (
  m: ModelState, rules: readonly Record<string, unknown>[], datum = "Synthetic datum",
) => ({ site: pin(m, "site"), datum, rules });
const execute = (m: ModelState, rules: readonly Record<string, unknown>[], datum?: string) => {
  const result = CIVIL_SITE_CONSTRAINTS_READ.run(m, input(m, rules, datum));
  if (!("rows" in result)) throw new Error(result.refused);
  return result;
};
function pin(m: ModelState, id: string) {
  const pins = CIVIL_SITE_EVIDENCE_PINS_READ.run(m, [id]);
  const match = Array.isArray(pins) ? pins[0] : null;
  if (!match) throw new Error("Missing test evidence " + id);
  return match;
}
function replace(m: ModelState, changed: BimElement): ModelState {
  return { ...m, elements: { ...m.elements, [changed.id]: changed } };
}
const elevation = (m: ModelState, x = 12) => ({ id: "elevation", basis, kind: "elevation",
  surface: pin(m, "gs-review-ground"), xMm: ft(x), yMm: ft(12), minMm: ft(99.9), maxMm: ft(100.1) });

function cover(m: ModelState) {
  const segment = Object.values(m.elements).find((row) => row.kind === "run_segment")!;
  return { id: "cover", basis, kind: "sampled_utility_cover", segment: pin(m, segment.id),
    surface: pin(m, "gs-review-ground"), level: pin(m, segment.levelId), system: pin(m, segment.systemId), minimumMm: ft(3), stepMm: ft(2) };
}

beforeAll(async () => {
  ({ model } = await runExample(KIT_EXAMPLE_SOURCES["civil-site-constraints"]!, {
    repoRoot: resolve(__dirname, "../../.."), modelId: "civil-site-constraints",
  }));
}, 120_000);

it("reads native site height and checks pipe cover at the pinned elevated host level", () => {
  const result = execute(model, [elevation(model), cover(model)]);
  expect(result.counts).toEqual({ meets: 2, doesNotMeet: 0, unresolved: 0 });
  expect(result.rows[0]!.measurements?.elevationMm).toBeCloseTo(30_480);
  // 100-ft ground minus 90-ft host, 5-ft axis offset, and half of a 114.3-mm OD.
  expect(result.rows[1]!.measurements?.minimumCoverMm).toBeCloseTo(1_466.85);
  expect(result.rows[1]!.measurements?.checkedSamples).toBe(11);
  const { sha256, ...unsigned } = result;
  expect(sha256).toBe(createHash("sha256").update(canonicalBytes(unsigned)).digest("hex"));
  expect(execute(model, [elevation(model), cover(model)])).toEqual(result);
});

it("applies the site's vertical transform and refuses a different or stale datum", () => {
  const site = model.elements.site as SiteElement;
  const shifted = replace(model, { ...site, basePointShared: { ...site.basePointShared, elevation: 3_000 } });
  expect(execute(shifted, [elevation(shifted)]).rows[0]).toMatchObject({
    status: "does_not_meet", measurements: { elevationMm: 33_480 },
  });
  const shiftedWithOldSite = CIVIL_SITE_CONSTRAINTS_READ.run(shifted, input(model, [elevation(model)]));
  expect(shiftedWithOldSite).toMatchObject({ rows: [{ status: "unresolved" }] });
  expect(execute(model, [elevation(model)], "Other datum").rows[0]!.status).toBe("unresolved");
});

it("does not pass empty, omitted or only partially sampled source geometry", () => {
  expect(execute(model, [elevation(model, 50)]).rows[0]!.status).toBe("unresolved");
  const rule = cover(model);
  const segment = model.elements[rule.segment.id]!;
  if (segment.kind !== "run_segment") throw new Error("Synthetic model needs a pipe.");
  const outside = replace(model, { ...segment, end: { ...segment.end, x: ft(45) } });
  expect(execute(outside, [cover(outside)]).rows[0]).toMatchObject({ status: "unresolved", message: expect.stringContaining("requested samples") });
  expect(execute(outside, [rule]).rows[0]!.status).toBe("unresolved");
  expect(execute(model, [{ ...rule, minimumMm: ft(8) }]).rows[0]!.status).toBe("does_not_meet");
  expect(CIVIL_SITE_CONSTRAINTS_READ.run(model, input(model, []))).toHaveProperty("refused");
  expect(CIVIL_SITE_EVIDENCE_PINS_READ.run(model, ["not-in-this-slice"])).toEqual([null]);
});

it("rejects a footprint edge through a concave parcel notch even with all vertices inside", () => {
  const parcel = model.elements["zone-review-parcel"] as Zone;
  const p = (m: ModelState) => ({ id: "parcel", basis, kind: "parcel_footprint",
    parcel: pin(m, parcel.id), footprint: pin(m, "zone-authored-work-footprint") });
  const notch = [xyz(0, 0), xyz(10, 0), xyz(10, 20), xyz(12, 20), xyz(12, 0), xyz(40, 0), xyz(40, 40), xyz(0, 40)];
  const narrowed = replace(model, { ...parcel, bounds: { ...parcel.bounds!, kind: "outline", outline: notch } } as Zone);
  expect(execute(model, [p(model)]).rows[0]!.status).toBe("meets");
  expect(execute(narrowed, [p(narrowed)]).rows[0]!.status).toBe("does_not_meet");
  expect(execute(narrowed, [p(model)]).rows[0]!.status).toBe("unresolved");
});

it("checks actual phase membership with the pinned limit, not a phase label match", () => {
  const limit = model.elements["zone-phase-grading-limit"] as Zone;
  const rule = { id: "phase", basis, kind: "phase_footprint", parcel: pin(model, "zone-review-parcel"),
    footprint: pin(model, "zone-authored-work-footprint"), limit: pin(model, limit.id), stage: pin(model, "review-phase-1") };
  expect(execute(model, [rule]).rows[0]!.status).toBe("meets");
  const small = replace(model, { ...limit, bounds: { ...limit.bounds!, kind: "outline",
    outline: [xyz(2, 2), xyz(10, 2), xyz(10, 30), xyz(2, 30)] } } as Zone);
  expect(execute(small, [{ ...rule, limit: pin(small, limit.id) }]).rows[0]!.status).toBe("does_not_meet");
  expect(execute(model, [{ ...rule, stage: pin(model, "site") }]).rows[0]!.status).toBe("unresolved");
});

it("distinguishes authored direction, unrealized access and unverified authority evidence", () => {
  const access = { id: "access", basis, kind: "access_grade", line: pin(model, "fl-review-access"), maxGradePct: 3, maxCrossSlopePct: 2 };
  const drain = { id: "drain", basis, kind: "drainage_grade", line: pin(model, "fl-review-drainage"), minFallPct: 0.9 };
  const strict = { ...access, maxCrossSlopePct: 0.5 };
  const external = { id: "external", basis, kind: "external_evidence", role: "utility_owner_approval", reference: "Proof not provided" };
  expect(execute(model, [access, drain, external]).rows.map((row) => row.status)).toEqual(["meets", "meets", "unresolved"]);
  expect(execute(model, [strict, { ...drain, minFallPct: 2 }]).rows.map((row) => row.status)).toEqual(["does_not_meet", "does_not_meet"]);
  const line = model.elements[access.line.id]!;
  const edited: BimElement & { readonly crossSlopePct: undefined } = { ...line, crossSlopePct: undefined };
  const missingCross = replace(model, edited);
  expect(execute(missingCross, [{ ...access, line: pin(missingCross, access.line.id) }]).rows[0]!.status).toBe("unresolved");
});
