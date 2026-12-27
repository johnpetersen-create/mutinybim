/**
 * @jest-environment node
 *
 * #2399 (related umbrella: #43): synthetic evidence-completeness test for
 * glazing-protection head records. Distinguishes complete authored
 * head/position records on a fictional glazing segment from a missing point,
 * wrong-side points, off-face/off-segment points, pipe-only records,
 * symbol-only or source-less records, and absent/mismatched requirements.
 *
 * Uses `benchmarks/station-9/heavy/chain/steps/07-sprinklers-b.ts` only as a
 * shape reference for authored head records. That generated benchmark is not
 * imported, edited, or assessed here.
 */
import {
  canonicalJson,
  readModelSnapshot,
  serviceById,
  validateModel,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

type Side = "west" | "east";

interface SyntheticGlazingRequirement {
  readonly id?: string;
  readonly glazingId?: string;
  readonly requiredSides?: readonly Side[];
  /** Fictional fixture spacing limit along the segment; not a real standard. */
  readonly maxInterval?: Measure;
  /** Fictional fixture max distance from glazing face; not a real standard. */
  readonly maxFaceOffset?: Measure;
}

interface AcceptedPoint {
  readonly id: string;
  readonly side: Side;
  readonly stationMm: number;
  readonly faceOffsetMm: number;
  readonly offsetMm: number;
  readonly source: string;
}

interface RejectedRecord {
  readonly id: string;
  readonly missingFields: readonly string[];
  readonly reason: string;
}

interface SideReport {
  readonly side: Side;
  readonly acceptedPointIds: readonly string[];
  readonly wrongSidePointIds: readonly string[];
  readonly offFacePointIds: readonly string[];
  readonly offSegmentPointIds: readonly string[];
  readonly uncoveredGapsMm: readonly { readonly fromMm: number; readonly toMm: number; readonly lengthMm: number }[];
  readonly missingFields: readonly string[];
}

interface EvidenceReport {
  readonly status: "Not assessed" | "Incomplete evidence" | "Evidence complete";
  readonly scope: "synthetic evidence completeness only; no coverage or code verdict";
  readonly glazingId: string;
  readonly requirementId: string | null;
  readonly segmentLengthMm: number | null;
  readonly firePipeSegmentIds: readonly string[];
  readonly acceptedPoints: readonly AcceptedPoint[];
  readonly rejectedRecords: readonly RejectedRecord[];
  readonly sides: readonly SideReport[];
  readonly missingFields: readonly string[];
  readonly reason: string;
}

const SCOPE = "synthetic evidence completeness only; no coverage or code verdict" as const;
const HEAD_TYPE_ID = "synthetic-window-head-type";
const NON_HEAD_TYPE_ID = "synthetic-marker-type";
const GLAZING_ID = "synthetic-glazing-1";
const GLAZING_LENGTH_MM = 4000;
const GLAZING_THICKNESS_MM = 100;
const GLAZING_HEIGHT_MM = 2900;
const PIPE_ELEVATION_MM = 2850;
const HEAD_OFFSET_MM = 2580;
const FIRE_SYSTEM_KINDS = new Set(["fire_protection_wet", "fire_protection_dry"]);

// Fictional fixture requirement supplied by this test, not a real standard or code threshold.
// Interval interpretation for this fixture: each eligible point covers maxInterval / 2 on either
// side along the segment, including up to both segment ends (0 and lengthMm).
const SYNTHETIC_REQUIREMENT: SyntheticGlazingRequirement = {
  id: "synthetic-req-1",
  glazingId: GLAZING_ID,
  requiredSides: ["west", "east"],
  maxInterval: measure("length", 2000, "mm"),
  maxFaceOffset: measure("length", 300, "mm"),
};

function syntheticPartType(familyName: string, typeName: string, key: string): PartTypeDefinition {
  return {
    familyName,
    typeName,
    category: "pipe_accessory",
    description: "Fictional record shape for evidence-completeness testing only.",
    typeParams: [],
    typeValues: {},
    instanceParams: [
      { name: "synthetic_glazing_id", label: "Glazing id", kind: "text" },
      { name: "synthetic_record_kind", label: "Record kind", kind: "text" },
      { name: "synthetic_source", label: "Authored source", kind: "text" },
      { name: "synthetic_symbol", label: "Drawn symbol", kind: "text" },
    ],
    connectors: [{
      id: "inlet", label: "Inlet", domain: "pipe", systemKind: "fire_protection_wet",
      shape: "round", diameter: 15, position: [0, 0, 100], direction: [0, 0, 1],
    }],
    geometry: [{ kind: "cylinder", center: [0, 0, 25], radius: 18, height: 50, axis: "z" }],
    symbol: [{ kind: "circle", center: [0, 0], radius: 20 }],
    tagFields: ["synthetic_symbol"],
    source: { kind: "script", key, version: "1" },
  };
}

function baseFixture(): Log {
  const m = twoLevels("synthetic-glazing-evidence");
  // North-south glazing segment from (0, 0) to (0, 4000); faces at x = -50 (west) and x = +50 (east).
  m.ok({
    type: "create_element",
    elementId: GLAZING_ID,
    levelId: "L1",
    kind: "wall",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: GLAZING_LENGTH_MM } },
    size: { thicknessMm: GLAZING_THICKNESS_MM, heightMm: GLAZING_HEIGHT_MM },
    label: "Synthetic Glazing Segment",
    values: { "synthetic.glazing": true },
  });
  return m;
}

function addWindowPipe(m: Log, idPrefix: string, xMm: number): void {
  m.ok({
    type: "route_run",
    idPrefix,
    levelId: "L1",
    domain: "pipe",
    elevationMm: PIPE_ELEVATION_MM,
    system: { id: "fp-win", kind: "fire_protection_wet", name: "Synthetic window zone" },
    size: { shape: "pipe", nominalMm: 32, material: "black_steel" },
    points: [{ x: xMm, y: 0 }, { x: xMm, y: GLAZING_LENGTH_MM }],
  });
}

function addPartRecord(
  m: Log,
  partId: string,
  xMm: number,
  yMm: number,
  opts: {
    readonly levelId?: string;
    readonly typeId?: string;
    readonly offsetMm?: number;
    readonly recordKind?: string | null;
    readonly source?: string | null;
    readonly symbol?: string | null;
    readonly glazingId?: string | null;
  } = {},
): void {
  const typeId = opts.typeId ?? HEAD_TYPE_ID;
  const values: Record<string, string> = {};
  const glazingId = opts.glazingId === undefined ? GLAZING_ID : opts.glazingId;
  const recordKind = opts.recordKind === undefined ? "authored_head_point" : opts.recordKind;
  const source = opts.source === undefined ? "synthetic-sheet:F-01" : opts.source;
  const symbol = opts.symbol === undefined ? "model-ws-synthetic" : opts.symbol;
  if (glazingId !== null) values.synthetic_glazing_id = glazingId;
  if (recordKind !== null) values.synthetic_record_kind = recordKind;
  if (source !== null) values.synthetic_source = source;
  if (symbol !== null) values.synthetic_symbol = symbol;
  m.ok({
    type: "place_part",
    partId,
    typeId,
    partType: m.head.elements[typeId]
      ? undefined
      : syntheticPartType(
        typeId === HEAD_TYPE_ID ? "Synthetic window sprinkler head" : "Synthetic non-head marker",
        typeId === HEAD_TYPE_ID ? "authored-point" : "marker",
        typeId === HEAD_TYPE_ID ? "synthetic.glazing-evidence-head" : "synthetic.glazing-evidence-marker",
      ),
    levelId: opts.levelId ?? "L1",
    discipline: "fire_sprinkler",
    position: { x: xMm, y: yMm },
    offsetMm: opts.offsetMm ?? HEAD_OFFSET_MM,
    values,
  });
}

function readLengthMm(m: Measure | undefined): number | null {
  if (!m) return null;
  try {
    const value = measureIn(m, "mm");
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const roundMm = (value: number): number => Math.round(value * 1000) / 1000;

function notAssessed(
  glazingId: string,
  requirementId: string | null,
  segmentLengthMm: number | null,
  firePipeSegmentIds: readonly string[],
  rejectedRecords: readonly RejectedRecord[],
  missingFields: readonly string[],
  reason: string,
): EvidenceReport {
  return {
    status: "Not assessed",
    scope: SCOPE,
    glazingId,
    requirementId,
    segmentLengthMm,
    firePipeSegmentIds,
    acceptedPoints: [],
    rejectedRecords,
    sides: [],
    missingFields: [...new Set(missingFields)].sort(),
    reason,
  };
}

function firePipeSegmentsOnLevel(model: ModelState, levelId: string | null): string[] {
  return Object.values(model.elements)
    .filter((el) => {
      if (el.kind !== "run_segment" || el.domain !== "pipe") return false;
      if (levelId !== null && el.levelId !== levelId) return false;
      const sys = model.elements[el.systemId];
      return sys?.kind === "mep_system" && FIRE_SYSTEM_KINDS.has(sys.systemKind);
    })
    .map((el) => el.id)
    .sort();
}

/**
 * Assess evidence completeness only. Does not define fire-safety rules,
 * default thresholds, hydraulic adequacy, or real-world sprinkler coverage.
 */
function assessGlazingEvidence(
  model: ModelState,
  glazingId: string,
  requirement: SyntheticGlazingRequirement | null | undefined,
): EvidenceReport {
  const glazing = model.elements[glazingId];
  const levelId = glazing?.kind === "wall" ? (glazing.placement?.levelId ?? glazing.partition?.level ?? null) : null;
  const firePipeIds = firePipeSegmentsOnLevel(model, levelId);

  const missingReq: string[] = [];
  if (!requirement) {
    missingReq.push("requirement");
  } else {
    if (!nonEmpty(requirement.id)) missingReq.push("requirement.id");
    const reqGlazingId = nonEmpty(requirement.glazingId);
    if (!reqGlazingId) missingReq.push("requirement.glazingId");
    else if (reqGlazingId !== glazingId) missingReq.push("requirement.glazingId_mismatch");
    if (!requirement.requiredSides?.length) missingReq.push("requirement.requiredSides");
    if (readLengthMm(requirement.maxInterval) === null) missingReq.push("requirement.maxInterval");
    if (readLengthMm(requirement.maxFaceOffset) === null) missingReq.push("requirement.maxFaceOffset");
  }

  const missingGlazing: string[] = [];
  if (!glazing || glazing.kind !== "wall") missingGlazing.push(`glazing.${glazingId}`);
  else if (!Number.isFinite(glazing.thickness) || glazing.thickness <= 0) missingGlazing.push("glazing.thickness");

  if (missingReq.length || missingGlazing.length || !requirement || !glazing || glazing.kind !== "wall") {
    return notAssessed(
      glazingId, nonEmpty(requirement?.id), null, firePipeIds, [], [...missingReq, ...missingGlazing],
      "Fixture requirement or glazing segment is absent, mismatched, or incomplete.",
    );
  }

  const dx = glazing.end.x - glazing.start.x;
  const dy = glazing.end.y - glazing.start.y;
  const lengthMm = Math.hypot(dx, dy);
  if (!Number.isFinite(lengthMm) || lengthMm <= 0) {
    return notAssessed(glazingId, requirement.id ?? null, null, firePipeIds, [], ["glazing.length"], "Glazing segment has zero or non-finite length.");
  }

  // Unit tangent along the segment; left normal maps to "west" when running +Y.
  const tx = dx / lengthMm;
  const ty = dy / lengthMm;
  const nx = -ty;
  const ny = tx;
  const halfThicknessMm = glazing.thickness / 2;
  const maxIntervalMm = readLengthMm(requirement.maxInterval)!;
  const maxFaceOffsetMm = readLengthMm(requirement.maxFaceOffset)!;
  const requiredSides = [...new Set(requirement.requiredSides!)].sort() as Side[];

  // Candidate boundary: only HEAD_TYPE_ID parts that are either unattributed
  // (flagged as missing synthetic_glazing_id) or linked to this glazingId.
  // Heads explicitly linked to another glazing segment are ignored; non-head
  // parts carrying matching metadata never qualify as head evidence.
  const candidates = Object.values(model.elements)
    .filter((el) => {
      if (el.kind !== "part" || el.typeId !== HEAD_TYPE_ID || el.levelId !== levelId) return false;
      const linked = nonEmpty(el.values.synthetic_glazing_id);
      return linked === null || linked === glazingId;
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const acceptedPoints: AcceptedPoint[] = [];
  const rejectedRecords: RejectedRecord[] = [];
  for (const part of candidates) {
    if (part.kind !== "part") continue;
    const missing: string[] = [];
    const recordKind = nonEmpty(part.values.synthetic_record_kind);
    const source = nonEmpty(part.values.synthetic_source);
    if (nonEmpty(part.values.synthetic_glazing_id) !== glazingId) missing.push("synthetic_glazing_id");
    if (!source) missing.push("synthetic_source");
    if (recordKind !== "authored_head_point") missing.push("synthetic_record_kind=authored_head_point");
    if (!Number.isFinite(part.position.x) || !Number.isFinite(part.position.y)) missing.push("position");
    if (!Number.isFinite(part.offsetMm)) missing.push("offsetMm");
    if (missing.length) {
      rejectedRecords.push({
        id: part.id,
        missingFields: missing,
        reason: recordKind === "symbol_only"
          ? "Symbol-only record is not accepted as authored head point evidence."
          : "Record is missing required authored head fields.",
      });
      continue;
    }
    const rx = part.position.x - glazing.start.x;
    const ry = part.position.y - glazing.start.y;
    const stationMm = rx * tx + ry * ty;
    const signedOffsetMm = rx * nx + ry * ny;
    acceptedPoints.push({
      id: part.id,
      side: signedOffsetMm >= 0 ? "west" : "east",
      stationMm,
      faceOffsetMm: Math.abs(signedOffsetMm) - halfThicknessMm,
      offsetMm: part.offsetMm,
      source: source!,
    });
  }

  if (acceptedPoints.length === 0) {
    return notAssessed(
      glazingId, requirement.id!, roundMm(lengthMm), firePipeIds, rejectedRecords,
      [
        "authored_head_points",
        ...requiredSides.map((s) => `points.${s}`),
        ...rejectedRecords.flatMap((r) => r.missingFields.map((f) => `${r.id}.${f}`)),
      ],
      "No authored head point records are present; fire pipe or symbols are not treated as coverage.",
    );
  }

  const sides: SideReport[] = [];
  const allMissing: string[] = [];
  const halfInterval = maxIntervalMm / 2;
  for (const side of requiredSides) {
    const onSide = acceptedPoints.filter((p) => p.side === side);
    const offFace = onSide.filter((p) => p.faceOffsetMm < 0 || p.faceOffsetMm > maxFaceOffsetMm);
    const offSegment = onSide.filter((p) => p.stationMm < 0 || p.stationMm > lengthMm);
    const eligible = onSide
      .filter((p) => p.faceOffsetMm >= 0 && p.faceOffsetMm <= maxFaceOffsetMm && p.stationMm >= 0 && p.stationMm <= lengthMm)
      .sort((a, b) => a.stationMm - b.stationMm || a.id.localeCompare(b.id));

    const uncoveredGapsMm: { fromMm: number; toMm: number; lengthMm: number }[] = [];
    let cursor = 0;
    for (const p of eligible) {
      const start = p.stationMm - halfInterval;
      if (start > cursor) {
        const toMm = Math.min(lengthMm, start);
        if (toMm > cursor) uncoveredGapsMm.push({ fromMm: roundMm(cursor), toMm: roundMm(toMm), lengthMm: roundMm(toMm - cursor) });
      }
      cursor = Math.max(cursor, p.stationMm + halfInterval);
    }
    if (cursor < lengthMm) {
      uncoveredGapsMm.push({ fromMm: roundMm(cursor), toMm: roundMm(lengthMm), lengthMm: roundMm(lengthMm - cursor) });
    }

    const wrongSidePointIds = acceptedPoints
      .filter((p) => p.side !== side && (eligible.length === 0 || !requiredSides.includes(p.side)))
      .map((p) => p.id);

    const sideMissing: string[] = [];
    if (eligible.length === 0) sideMissing.push(`points.${side}`);
    if (uncoveredGapsMm.length) sideMissing.push(`interval_coverage.${side}`);
    sideMissing.sort();
    allMissing.push(...sideMissing);
    sides.push({
      side,
      acceptedPointIds: eligible.map((p) => p.id),
      wrongSidePointIds,
      offFacePointIds: offFace.map((p) => p.id),
      offSegmentPointIds: offSegment.map((p) => p.id),
      uncoveredGapsMm,
      missingFields: sideMissing,
    });
  }

  for (const r of rejectedRecords) allMissing.push(...r.missingFields.map((f) => `${r.id}.${f}`));
  const missingFields = [...new Set(allMissing)].sort();
  return {
    status: missingFields.length === 0 ? "Evidence complete" : "Incomplete evidence",
    scope: SCOPE,
    glazingId,
    requirementId: requirement.id!,
    segmentLengthMm: roundMm(lengthMm),
    firePipeSegmentIds: firePipeIds,
    acceptedPoints: acceptedPoints.map((p) => ({
      ...p,
      stationMm: roundMm(p.stationMm),
      faceOffsetMm: roundMm(p.faceOffsetMm),
      offsetMm: roundMm(p.offsetMm),
    })),
    rejectedRecords,
    sides,
    missingFields,
    reason: missingFields.length === 0
      ? "Authored points satisfy the synthetic fixture requirement on all required sides (no real standard asserted)."
      : "Authored point evidence is incomplete for the synthetic fixture requirement.",
  };
}

describe("#2399 synthetic glazing-protection evidence completeness", () => {
  it("registers fire_protection_wet in the active service registry", () => {
    expect(serviceById("fire_protection_wet")).toMatchObject({
      id: "fire_protection_wet",
      discipline: "fire_protection",
    });
  });

  it("reports complete evidence across both sides, ignores other segments and non-head parts, and survives snapshot reopen", () => {
    const m = baseFixture();
    addWindowPipe(m, "win-pipe-w", -250);
    addWindowPipe(m, "win-pipe-e", 250);
    addPartRecord(m, "head-w-1", -250, 1000);
    addPartRecord(m, "head-w-2", -250, 3000);
    addPartRecord(m, "head-e-1", 250, 1000);
    addPartRecord(m, "head-e-2", 250, 3000);
    // Explicitly attributed to another glazing segment (even without a source): must not taint GLAZING_ID.
    addPartRecord(m, "head-other-1", 250, 1000, { glazingId: "other-glazing", source: null });
    // Non-head part with matching synthetic metadata: must not qualify as head evidence.
    addPartRecord(m, "non-head-1", 250, 2000, { typeId: NON_HEAD_TYPE_ID });

    const reopened = readModelSnapshot(canonicalJson(m.head), "synthetic glazing evidence");
    expect(validateModel(reopened)).toEqual([]);

    const report = assessGlazingEvidence(m.head, GLAZING_ID, SYNTHETIC_REQUIREMENT);
    expect(canonicalJson(assessGlazingEvidence(reopened, GLAZING_ID, SYNTHETIC_REQUIREMENT))).toBe(canonicalJson(report));
    expect(report).toMatchObject({
      status: "Evidence complete",
      glazingId: GLAZING_ID,
      requirementId: "synthetic-req-1",
      segmentLengthMm: 4000,
      firePipeSegmentIds: ["win-pipe-e-s1", "win-pipe-w-s1"],
      missingFields: [],
      rejectedRecords: [],
    });
    expect(report.acceptedPoints.map((p) => p.id)).toEqual(["head-e-1", "head-e-2", "head-w-1", "head-w-2"]);
    expect(report.sides).toEqual([
      { side: "east", acceptedPointIds: ["head-e-1", "head-e-2"], wrongSidePointIds: [], offFacePointIds: [], offSegmentPointIds: [], uncoveredGapsMm: [], missingFields: [] },
      { side: "west", acceptedPointIds: ["head-w-1", "head-w-2"], wrongSidePointIds: [], offFacePointIds: [], offSegmentPointIds: [], uncoveredGapsMm: [], missingFields: [] },
    ]);
  });

  it("does not count matching head positions on another level", () => {
    const m = baseFixture();
    addWindowPipe(m, "win-pipe-w", -250);
    addWindowPipe(m, "win-pipe-e", 250);
    for (const x of [-250, 250]) for (const y of [1000, 3000]) {
      addPartRecord(m, `other-${x}-${y}`, x, y, { levelId: "L2" });
    }
    expect(validateModel(m.head)).toEqual([]);
    const report = assessGlazingEvidence(m.head, GLAZING_ID, SYNTHETIC_REQUIREMENT);
    expect(report).toMatchObject({ status: "Not assessed", acceptedPoints: [] });
    expect(report.missingFields).toContain("authored_head_points");
  });

  it("identifies a missing point and responds to the supplied fixture interval", () => {
    const m = baseFixture();
    addWindowPipe(m, "win-pipe-w", -250);
    addWindowPipe(m, "win-pipe-e", 250);
    addPartRecord(m, "head-w-1", -250, 1000);
    addPartRecord(m, "head-w-2", -250, 3000);
    addPartRecord(m, "head-e-1", 250, 1000);

    const report = assessGlazingEvidence(m.head, GLAZING_ID, SYNTHETIC_REQUIREMENT);
    expect(report.status).toBe("Incomplete evidence");
    expect(report.missingFields).toEqual(["interval_coverage.east"]);
    expect(report.sides.find((s) => s.side === "east")).toMatchObject({
      acceptedPointIds: ["head-e-1"],
      uncoveredGapsMm: [{ fromMm: 2000, toMm: 4000, lengthMm: 2000 }],
    });
    // Relaxing only the fixture's interval flips the verdict, showing the report responds to the supplied value.
    const relaxed = assessGlazingEvidence(m.head, GLAZING_ID, { ...SYNTHETIC_REQUIREMENT, maxInterval: measure("length", 6000, "mm") });
    expect(relaxed).toMatchObject({ status: "Evidence complete", missingFields: [] });
  });

  it("distinguishes wrong-side points from missing coverage on the required side", () => {
    const m = baseFixture();
    addWindowPipe(m, "win-pipe-w", -250);
    addWindowPipe(m, "win-pipe-e", 250);
    addPartRecord(m, "head-w-1", -250, 1000);
    addPartRecord(m, "head-w-2", -250, 3000);

    expect(assessGlazingEvidence(m.head, GLAZING_ID, SYNTHETIC_REQUIREMENT)).toMatchObject({
      status: "Incomplete evidence",
      missingFields: ["interval_coverage.east", "points.east"],
    });
    const eastOnly = assessGlazingEvidence(m.head, GLAZING_ID, { ...SYNTHETIC_REQUIREMENT, requiredSides: ["east"] });
    expect(eastOnly.sides).toMatchObject([{
      side: "east",
      acceptedPointIds: [],
      wrongSidePointIds: ["head-w-1", "head-w-2"],
      uncoveredGapsMm: [{ fromMm: 0, toMm: 4000, lengthMm: 4000 }],
    }]);
  });

  it("excludes off-face and fractionally off-segment points without rounding them inside", () => {
    const m = baseFixture();
    addPartRecord(m, "head-w-1", -250, 1000);
    addPartRecord(m, "head-w-2", -250, 3000);
    // Face is at x = +50: x = 350.4 gives face offset 300.4 mm (> 300 mm fixture limit).
    addPartRecord(m, "head-e-far", 350.4, 1000);
    // Segment ends at y = 4000: y = 4000.4 is fractionally past the end.
    addPartRecord(m, "head-e-past", 250, 4000.4);

    const report = assessGlazingEvidence(m.head, GLAZING_ID, SYNTHETIC_REQUIREMENT);
    expect(report.status).toBe("Incomplete evidence");
    expect(report.sides.find((s) => s.side === "east")).toMatchObject({
      acceptedPointIds: [],
      offFacePointIds: ["head-e-far"],
      offSegmentPointIds: ["head-e-past"],
      missingFields: ["interval_coverage.east", "points.east"],
    });
  });

  it("outputs Not assessed for pipe-only, symbol-only, source-less, or non-head-only records", () => {
    const m = baseFixture();
    addWindowPipe(m, "win-pipe-w", -250);
    addWindowPipe(m, "win-pipe-e", 250);
    expect(assessGlazingEvidence(m.head, GLAZING_ID, SYNTHETIC_REQUIREMENT)).toMatchObject({
      status: "Not assessed",
      firePipeSegmentIds: ["win-pipe-e-s1", "win-pipe-w-s1"],
      acceptedPoints: [],
      missingFields: ["authored_head_points", "points.east", "points.west"],
    });

    addPartRecord(m, "sym-only-1", -250, 1000, { recordKind: "symbol_only" });
    addPartRecord(m, "no-source-1", 250, 1000, { source: null });
    addPartRecord(m, "marker-1", 250, 3000, { typeId: NON_HEAD_TYPE_ID });
    expect(assessGlazingEvidence(m.head, GLAZING_ID, SYNTHETIC_REQUIREMENT)).toMatchObject({
      status: "Not assessed",
      acceptedPoints: [],
      rejectedRecords: [
        { id: "no-source-1", missingFields: ["synthetic_source"] },
        { id: "sym-only-1", missingFields: ["synthetic_record_kind=authored_head_point"] },
      ],
    });
  });

  it("outputs Not assessed when the fixture requirement is absent, incomplete, or mismatched", () => {
    const m = baseFixture();
    addPartRecord(m, "head-w-1", -250, 1000);
    addPartRecord(m, "head-w-2", -250, 3000);
    addPartRecord(m, "head-e-1", 250, 1000);
    addPartRecord(m, "head-e-2", 250, 3000);

    expect(assessGlazingEvidence(m.head, GLAZING_ID, null)).toMatchObject({
      status: "Not assessed",
      missingFields: ["requirement"],
    });
    expect(assessGlazingEvidence(m.head, GLAZING_ID, { id: "incomplete-req", glazingId: GLAZING_ID })).toMatchObject({
      status: "Not assessed",
      requirementId: "incomplete-req",
      missingFields: ["requirement.maxFaceOffset", "requirement.maxInterval", "requirement.requiredSides"],
    });
    expect(assessGlazingEvidence(m.head, GLAZING_ID, { ...SYNTHETIC_REQUIREMENT, glazingId: "other-glazing" })).toMatchObject({
      status: "Not assessed",
      requirementId: "synthetic-req-1",
      missingFields: ["requirement.glazingId_mismatch"],
    });
  });
});
