// SPDX-License-Identifier: Apache-2.0
import type { UnitSystem } from "@permitzip/bim-kernel";
import type { RiskBucket, RiskBucketKind, RiskReport, RiskSource, RiskSpatialSnapshot } from "./risk-report";

/**
 * Risk report trend over ordered milestones (#2282, Later Step 1):
 * compares two or more `RiskReport` snapshots (from saved versions or explicit
 * script snapshots) using the exact same `evaluateRiskReport` bucketing.
 *
 * Counts by source, density (per 1,000 sf or per 100 m²), signed deltas and
 * direction ("down" | "up" | "unchanged" | "new" | "resolved") are reported
 * side by side per bucket, per level, and for unlocated findings.
 * There is no single composite risk score: ranking stays the reader's call.
 */

export const MAX_RISK_TREND_VERSIONS = 10;

export const RISK_TREND_DIRECTIONS = ["down", "up", "unchanged", "new", "resolved"] as const;
export type RiskTrendDirection = (typeof RISK_TREND_DIRECTIONS)[number];

export const RISK_TREND_BUCKET_STATUSES = ["kept", "added", "removed", "transient"] as const;
export type RiskTrendBucketStatus = (typeof RISK_TREND_BUCKET_STATUSES)[number];

export interface RiskTrendMilestoneInput {
  /** Human-readable milestone label (e.g. saved version name "Issue 1" or "Rev 12"). */
  readonly label: string;
  readonly versionId?: string;
  readonly revision: number;
  readonly report: RiskReport;
  /** Optional spatial metadata from the snapshot's `ModelState`, distinguishing cleared rooms from deleted rooms. */
  readonly spatial?: RiskSpatialSnapshot;
}

export interface RiskTrendMilestone {
  readonly label: string;
  readonly versionId?: string;
  readonly revision: number;
  /** Findings per source at this milestone. */
  readonly totals: Readonly<Record<string, number>>;
  /** Total findings across all sources at this milestone. */
  readonly total: number;
  readonly unlocatedTotal: number;
}

export interface RiskTrendPoint {
  readonly label: string;
  readonly versionId?: string;
  readonly revision: number;
  /** Whether the bucket existed at this milestone (false when a room was absent in this version). */
  readonly present: boolean;
  readonly area: number | null;
  readonly counts: Readonly<Record<string, number>>;
  readonly total: number;
  readonly density: Readonly<Record<string, number>> | null;
  /** Signed total finding delta from the immediately preceding milestone (null on the first milestone). */
  readonly deltaTotal: number | null;
  /** Signed per-source delta from the immediately preceding milestone (null on the first milestone). */
  readonly deltaBySource: Readonly<Record<string, number>> | null;
  /** Signed total density delta from the immediately preceding milestone (null on the first milestone or when either side lacks density). */
  readonly deltaDensity: number | null;
  /** Direction compared to the immediately preceding milestone (null on the first milestone). */
  readonly direction: RiskTrendDirection | null;
}

export interface RiskTrendBucket {
  readonly key: string;
  readonly levelId: string;
  readonly levelName: string;
  readonly roomId?: string;
  readonly roomName?: string;
  readonly roomNumber?: string;
  /** Lifecycle across the trend: present at both ends (`kept`), appeared after first (`added`), gone before last (`removed`), or only in the middle (`transient`). */
  readonly status: RiskTrendBucketStatus;
  readonly points: readonly RiskTrendPoint[];
  readonly latestTotal: number;
  readonly latestDensity: number | null;
  /** Signed change from the first milestone to the last milestone (null when only 1 milestone). */
  readonly netDeltaTotal: number | null;
  readonly netDeltaBySource: Readonly<Record<string, number>> | null;
  readonly netDeltaDensity: number | null;
  /** Overall direction from the first milestone to the last milestone (null when only 1 milestone). */
  readonly direction: RiskTrendDirection | null;
}

export interface RiskTrendLevel {
  readonly levelId: string;
  readonly levelName: string;
  readonly points: readonly RiskTrendPoint[];
  readonly latestTotal: number;
  readonly latestDensity: number | null;
  readonly netDeltaTotal: number | null;
  readonly netDeltaBySource: Readonly<Record<string, number>> | null;
  readonly netDeltaDensity: number | null;
  readonly direction: RiskTrendDirection | null;
}

export interface RiskTrendUnlocatedPoint {
  readonly label: string;
  readonly versionId?: string;
  readonly revision: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly total: number;
  readonly deltaTotal: number | null;
  readonly deltaBySource: Readonly<Record<string, number>> | null;
  readonly direction: RiskTrendDirection | null;
}

export interface RiskTrendUnlocated {
  readonly points: readonly RiskTrendUnlocatedPoint[];
  readonly latestTotal: number;
  readonly netDeltaTotal: number | null;
  readonly netDeltaBySource: Readonly<Record<string, number>> | null;
  readonly direction: RiskTrendDirection | null;
}

export interface RiskTrendOptions {
  /** At most this many buckets (default 20, at most 200). */
  readonly maxBuckets?: number;
}

export interface RiskTrendReport {
  readonly bucket: RiskBucketKind;
  readonly units: UnitSystem;
  readonly areaUnit: "sf" | "m²";
  readonly densityPer: "1,000 sf" | "100 m²";
  readonly sources: readonly RiskSource[];
  readonly milestones: readonly RiskTrendMilestone[];
  /** Per-bucket trends sorted by latest total descending, then peak total descending, then level and room name. A sort, not a score. */
  readonly buckets: readonly RiskTrendBucket[];
  readonly omittedBuckets: number;
  /** Per-level rollup across milestones (sums all findings on each level). */
  readonly levels: readonly RiskTrendLevel[];
  /** Trend of findings that had no point, no located element and no level. */
  readonly unlocated: RiskTrendUnlocated;
  /** Model-wide totals trend across milestones. */
  readonly overall: {
    readonly latestTotal: number;
    readonly netDeltaTotal: number | null;
    readonly netDeltaBySource: Readonly<Record<string, number>> | null;
    readonly direction: RiskTrendDirection | null;
  };
}

const DEFAULT_BUCKETS = 20;
const MAX_BUCKETS = 200;

const round2 = (n: number) => Math.round(n * 100) / 100;

export function trendDirectionOf(prevTotal: number, currTotal: number): RiskTrendDirection {
  if (prevTotal === 0 && currTotal > 0) return "new";
  if (prevTotal > 0 && currTotal === 0) return "resolved";
  if (currTotal > prevTotal) return "up";
  if (currTotal < prevTotal) return "down";
  return "unchanged";
}

function zeroCounts(sources: readonly RiskSource[]): Record<string, number> {
  return Object.fromEntries(sources.map((s) => [s, 0]));
}

function normalizeCounts(sources: readonly RiskSource[], raw: Readonly<Record<string, number>>): Record<string, number> {
  const out = zeroCounts(sources);
  for (const s of sources) out[s] = raw[s] ?? 0;
  return out;
}

function deltaCounts(sources: readonly RiskSource[], prev: Readonly<Record<string, number>>, curr: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of sources) out[s] = (curr[s] ?? 0) - (prev[s] ?? 0);
  return out;
}

function densityOf(sources: readonly RiskSource[], counts: Readonly<Record<string, number>>, total: number, area: number | null, densityBase: number): Record<string, number> | null {
  if (area === null || area <= 0) return null;
  const out: Record<string, number> = {};
  for (const s of sources) out[s] = round2(((counts[s] ?? 0) * densityBase) / area);
  out.total = round2((total * densityBase) / area);
  return out;
}

function lifecycleStatus(firstPresent: boolean, lastPresent: boolean): RiskTrendBucketStatus {
  if (firstPresent && lastPresent) return "kept";
  if (!firstPresent && lastPresent) return "added";
  if (firstPresent && !lastPresent) return "removed";
  return "transient";
}

function buildPoints(
  milestones: readonly RiskTrendMilestoneInput[],
  sources: readonly RiskSource[],
  densityBase: number,
  readAt: (m: RiskTrendMilestoneInput, index: number) => {
    readonly present: boolean;
    readonly area: number | null;
    readonly counts: Record<string, number>;
    readonly total: number;
    readonly density: Readonly<Record<string, number>> | null;
  },
): RiskTrendPoint[] {
  const points: RiskTrendPoint[] = [];
  for (let i = 0; i < milestones.length; i++) {
    const m = milestones[i];
    if (!m) continue;
    const reading = readAt(m, i);
    const prev = i > 0 ? (points[i - 1] ?? null) : null;
    const prevDensity = prev?.density?.total ?? null;
    const currDensity = reading.density?.total ?? null;
    points.push({
      label: m.label,
      ...(m.versionId !== undefined ? { versionId: m.versionId } : {}),
      revision: m.revision,
      present: reading.present,
      area: reading.area,
      counts: reading.counts,
      total: reading.total,
      density: reading.density ?? densityOf(sources, reading.counts, reading.total, reading.area, densityBase),
      deltaTotal: prev ? reading.total - prev.total : null,
      deltaBySource: prev ? deltaCounts(sources, prev.counts, reading.counts) : null,
      deltaDensity: prev && prevDensity !== null && currDensity !== null ? round2(currDensity - prevDensity) : null,
      direction: prev ? trendDirectionOf(prev.total, reading.total) : null,
    });
  }
  return points;
}

function summarizeSpan(points: readonly RiskTrendPoint[], sources: readonly RiskSource[]) {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) {
    return {
      latestTotal: 0,
      latestDensity: null,
      netDeltaTotal: null,
      netDeltaBySource: null,
      netDeltaDensity: null,
      direction: null,
    };
  }
  const hasSpan = points.length >= 2;
  const firstDensity = first.density?.total ?? null;
  const lastDensity = last.density?.total ?? null;
  return {
    latestTotal: last.total,
    latestDensity: lastDensity,
    netDeltaTotal: hasSpan ? last.total - first.total : null,
    netDeltaBySource: hasSpan ? deltaCounts(sources, first.counts, last.counts) : null,
    netDeltaDensity: hasSpan && firstDensity !== null && lastDensity !== null ? round2(lastDensity - firstDensity) : null,
    direction: hasSpan ? trendDirectionOf(first.total, last.total) : null,
  };
}

/**
 * Computes per-bucket, per-level, unlocated, and model-wide finding trends
 * across an ordered list of risk report milestones. Reuses `RiskReport` outputs
 * directly — zero duplicate bucketing and no single composite risk score.
 */
export function evaluateRiskTrend(
  milestonesInput: readonly RiskTrendMilestoneInput[],
  options: RiskTrendOptions = {},
): RiskTrendReport {
  if (!Array.isArray(milestonesInput as unknown) || milestonesInput.length === 0) {
    throw new Error("Name at least one milestone to build a risk trend.");
  }
  const milestones: readonly RiskTrendMilestoneInput[] = milestonesInput;
  if (milestones.length > MAX_RISK_TREND_VERSIONS) {
    throw new Error(`A risk trend compares at most ${MAX_RISK_TREND_VERSIONS} versions; ${milestones.length} were given.`);
  }
  if (options.maxBuckets !== undefined && (typeof options.maxBuckets !== "number" || !Number.isInteger(options.maxBuckets) || options.maxBuckets < 1)) {
    throw new Error("maxBuckets is a whole number, 1 or more.");
  }

  const firstMilestone = milestones[0];
  if (!firstMilestone) {
    throw new Error("Name at least one milestone to build a risk trend.");
  }
  const firstReport = firstMilestone.report;
  const bucketKind = firstReport.bucket;
  const units = firstReport.units;
  const areaUnit = firstReport.areaUnit;
  const densityPer = firstReport.densityPer;
  const densityBase = units === "metric" ? 100 : 1000;

  const sourceList: RiskSource[] = [];
  const sourceSeen = new Set<RiskSource>();
  for (let i = 0; i < milestones.length; i++) {
    const m = milestones[i];
    if (!m) continue;
    if (typeof m.label !== "string" || !m.label.trim()) {
      throw new Error(`Milestone ${i + 1} needs a non-empty label.`);
    }
    if (!Number.isSafeInteger(m.revision) || m.revision < 0) {
      throw new Error(`Milestone "${m.label}" needs a whole revision number, 0 or more.`);
    }
    if (m.report.bucket !== bucketKind) {
      throw new Error(`All milestones in a risk trend must use the same bucket kind ("${bucketKind}"), but "${m.label}" used "${m.report.bucket}".`);
    }
    if (m.report.units !== units) {
      throw new Error(`All milestones in a risk trend must use the same units ("${units}"), but "${m.label}" used "${m.report.units}".`);
    }
    for (const s of m.report.sources) {
      if (!sourceSeen.has(s)) {
        sourceSeen.add(s);
        sourceList.push(s);
      }
    }
  }

  // Index each milestone's buckets and spatial snapshot for O(1) lookup.
  const bucketMaps = milestones.map((m) => new Map<string, RiskBucket>(m.report.buckets.map((b: RiskBucket) => [b.key, b])));
  const existingKeySets = milestones.map((m) => (m.spatial ? new Set(m.spatial.existingKeys) : null));

  // Collect metadata for every bucket key seen in any milestone (latest metadata wins for renamed rooms/levels).
  interface BucketMeta {
    key: string;
    levelId: string;
    levelName: string;
    roomId?: string;
    roomName?: string;
    roomNumber?: string;
  }
  const bucketMeta = new Map<string, BucketMeta>();
  const levelNames = new Map<string, string>();
  for (const m of milestones) {
    for (const b of m.report.buckets) {
      levelNames.set(b.levelId, b.levelName);
      bucketMeta.set(b.key, {
        key: b.key,
        levelId: b.levelId,
        levelName: b.levelName,
        ...(b.roomId !== undefined ? { roomId: b.roomId } : {}),
        ...(b.roomName !== undefined ? { roomName: b.roomName } : {}),
        ...(b.roomNumber !== undefined ? { roomNumber: b.roomNumber } : {}),
      });
    }
  }

  const allBuckets: RiskTrendBucket[] = [];
  for (const meta of bucketMeta.values()) {
    const points = buildPoints(milestones, sourceList, densityBase, (m, i) => {
      const b = bucketMaps[i]?.get(meta.key);
      if (b) {
        const counts = normalizeCounts(sourceList, b.counts);
        return {
          present: true,
          area: b.area,
          counts,
          total: b.total,
          density: b.area !== null && b.area > 0 ? densityOf(sourceList, counts, b.total, b.area, densityBase) : null,
        };
      }
      const existing = existingKeySets[i] ?? null;
      const present = existing ? existing.has(meta.key) : false;
      const area = present && m.spatial
        ? (meta.roomId ? (m.spatial.roomAreas[meta.key] ?? null) : (bucketKind === "level" ? (m.spatial.levelAreas[meta.levelId] ?? null) : null))
        : null;
      const counts = zeroCounts(sourceList);
      return {
        present,
        area,
        counts,
        total: 0,
        density: densityOf(sourceList, counts, 0, area, densityBase),
      };
    });

    const firstKeySet = existingKeySets[0] ?? null;
    const lastKeySet = existingKeySets[milestones.length - 1] ?? null;
    const firstExisted = firstKeySet ? firstKeySet.has(meta.key) : (points[0]?.present ?? false);
    const lastExisted = lastKeySet ? lastKeySet.has(meta.key) : (points[points.length - 1]?.present ?? false);

    allBuckets.push({
      key: meta.key,
      levelId: meta.levelId,
      levelName: meta.levelName,
      ...(meta.roomId !== undefined ? { roomId: meta.roomId } : {}),
      ...(meta.roomName !== undefined ? { roomName: meta.roomName } : {}),
      ...(meta.roomNumber !== undefined ? { roomNumber: meta.roomNumber } : {}),
      status: lifecycleStatus(firstExisted, lastExisted),
      points,
      ...summarizeSpan(points, sourceList),
    });
  }

  const peakTotal = (b: RiskTrendBucket) => Math.max(0, ...b.points.map((p) => p.total));
  allBuckets.sort(
    (a, b) =>
      b.latestTotal - a.latestTotal
      || peakTotal(b) - peakTotal(a)
      || a.levelName.localeCompare(b.levelName)
      || (a.roomName ?? "").localeCompare(b.roomName ?? "")
      || a.key.localeCompare(b.key),
  );
  const cap = Math.max(1, Math.min(MAX_BUCKETS, Math.floor(options.maxBuckets ?? DEFAULT_BUCKETS)));
  const buckets = allBuckets.slice(0, cap);
  const omittedBuckets = Math.max(0, allBuckets.length - cap);

  // Per-level rollup across milestones.
  const levels: RiskTrendLevel[] = [];
  for (const [levelId, levelName] of levelNames) {
    const points = buildPoints(milestones, sourceList, densityBase, (m, i) => {
      const levelBuckets = m.report.buckets.filter((b) => b.levelId === levelId);
      const counts = zeroCounts(sourceList);
      let total = 0;
      for (const b of levelBuckets) {
        total += b.total;
        for (const s of sourceList) counts[s] = (counts[s] ?? 0) + (b.counts[s] ?? 0);
      }
      const existing = existingKeySets[i];
      const present = levelBuckets.length > 0 || (existing ? existing.has(`level:${levelId}`) : false);
      let area: number | null = null;
      if (bucketKind === "level") {
        const direct = levelBuckets.find((b: RiskBucket) => b.key === `level:${levelId}`);
        area = direct ? direct.area : (m.spatial?.levelAreas[levelId] ?? null);
      } else if (m.spatial && m.spatial.levelAreas[levelId] !== undefined) {
        area = m.spatial.levelAreas[levelId] ?? null;
      } else {
        // Fallback when only room reports were supplied without ModelState spatial snapshots: sum distinct room bucket areas on this level.
        let sum = 0;
        let hasRoomArea = false;
        for (const b of levelBuckets) {
          if (b.roomId && b.area !== null && b.area > 0) {
            sum += b.area;
            hasRoomArea = true;
          }
        }
        area = hasRoomArea ? round2(sum) : null;
      }
      return {
        present,
        area,
        counts,
        total,
        density: densityOf(sourceList, counts, total, area, densityBase),
      };
    });
    levels.push({
      levelId,
      levelName,
      points,
      ...summarizeSpan(points, sourceList),
    });
  }
  levels.sort((a, b) => b.latestTotal - a.latestTotal || a.levelName.localeCompare(b.levelName) || a.levelId.localeCompare(b.levelId));

  // Unlocated findings trend across milestones.
  const unlocatedPoints: RiskTrendUnlocatedPoint[] = [];
  for (let i = 0; i < milestones.length; i++) {
    const m = milestones[i];
    if (!m) continue;
    const counts = normalizeCounts(sourceList, m.report.unlocated.counts);
    const total = m.report.unlocated.total;
    const prev = i > 0 ? (unlocatedPoints[i - 1] ?? null) : null;
    unlocatedPoints.push({
      label: m.label,
      ...(m.versionId !== undefined ? { versionId: m.versionId } : {}),
      revision: m.revision,
      counts,
      total,
      deltaTotal: prev ? total - prev.total : null,
      deltaBySource: prev ? deltaCounts(sourceList, prev.counts, counts) : null,
      direction: prev ? trendDirectionOf(prev.total, total) : null,
    });
  }
  const firstUnlocated = unlocatedPoints[0];
  const lastUnlocated = unlocatedPoints[unlocatedPoints.length - 1];
  const hasSpan = milestones.length >= 2 && firstUnlocated !== undefined && lastUnlocated !== undefined;
  const unlocated: RiskTrendUnlocated = {
    points: unlocatedPoints,
    latestTotal: lastUnlocated?.total ?? 0,
    netDeltaTotal: hasSpan ? lastUnlocated.total - firstUnlocated.total : null,
    netDeltaBySource: hasSpan ? deltaCounts(sourceList, firstUnlocated.counts, lastUnlocated.counts) : null,
    direction: hasSpan ? trendDirectionOf(firstUnlocated.total, lastUnlocated.total) : null,
  };

  // Milestone headers and model-wide overall trend.
  const milestoneHeaders: RiskTrendMilestone[] = milestones.map((m) => {
    const totals = normalizeCounts(sourceList, m.report.totals);
    const total = sourceList.reduce((sum, s) => sum + (totals[s] ?? 0), 0);
    return {
      label: m.label,
      ...(m.versionId !== undefined ? { versionId: m.versionId } : {}),
      revision: m.revision,
      totals,
      total,
      unlocatedTotal: m.report.unlocated.total,
    };
  });
  const firstHeader = milestoneHeaders[0];
  const lastHeader = milestoneHeaders[milestoneHeaders.length - 1];
  const hasHeaderSpan = milestoneHeaders.length >= 2 && firstHeader !== undefined && lastHeader !== undefined;
  const overall = {
    latestTotal: lastHeader?.total ?? 0,
    netDeltaTotal: hasHeaderSpan ? lastHeader.total - firstHeader.total : null,
    netDeltaBySource: hasHeaderSpan ? deltaCounts(sourceList, firstHeader.totals, lastHeader.totals) : null,
    direction: hasHeaderSpan ? trendDirectionOf(firstHeader.total, lastHeader.total) : null,
  };

  return {
    bucket: bucketKind,
    units,
    areaUnit,
    densityPer,
    sources: sourceList,
    milestones: milestoneHeaders,
    buckets,
    omittedBuckets,
    levels,
    unlocated,
    overall,
  };
}
