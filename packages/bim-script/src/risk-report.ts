// SPDX-License-Identifier: Apache-2.0
/**
 * Re-exported from `@permitzip/bim-lint` so scripts, MCP host reads, and the
 * editor all share the exact same risk bucketing and trend primitives.
 */
export {
  MAX_RISK_TREND_VERSIONS,
  RISK_BUCKETS,
  RISK_SOURCES,
  RISK_TREND_BUCKET_STATUSES,
  RISK_TREND_DIRECTIONS,
  evaluateRiskReport,
  evaluateRiskTrend,
  openQuestionsOf,
  riskSpatialSnapshotOf,
  trendDirectionOf,
  type RiskBucket,
  type RiskBucketKind,
  type RiskChangeInput,
  type RiskChanges,
  type RiskFindingInput,
  type RiskLocatedBy,
  type RiskReport,
  type RiskReportOptions,
  type RiskSource,
  type RiskSpatialSnapshot,
  type RiskTrendBucket,
  type RiskTrendBucketStatus,
  type RiskTrendDirection,
  type RiskTrendLevel,
  type RiskTrendMilestone,
  type RiskTrendMilestoneInput,
  type RiskTrendOptions,
  type RiskTrendPoint,
  type RiskTrendReport,
  type RiskTrendUnlocated,
  type RiskTrendUnlocatedPoint,
} from "@permitzip/bim-lint";
