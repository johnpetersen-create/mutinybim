// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CONTENT_DIGEST_RE } from "../authorship/canonical";
import { ELEMENT_ID_MAX_LENGTH } from "../ids";
import { asElementId, type ElementId, type Vec2 } from "../types";

/**
 * Shared types and strict wire schemas for opted-in plan surface coverage targets
 * and explicit gap/exclusion confirmations. Trade-neutral: specific slab classes
 * that count as finishes are contributed by add-ons via `SURFACE_COVERAGE_SLAB_CLASS_POINT`.
 */

export const MAX_SURFACE_COVERAGE_FINISHES = 64;
export const MAX_SURFACE_COVERAGE_EXCLUSIONS = 64;
export const MAX_SURFACE_COVERAGE_CORNERS = 512;
export const DEFAULT_SURFACE_COVERAGE_TOLERANCE_MM2 = 1;

export interface SurfaceCoverageZoneSpec {
  readonly levelId: string;
  readonly outline: readonly Vec2[];
  /** Finish top height above the level datum in mm. Absent: 0 mm (level datum). */
  readonly offsetMm?: number;
}

export type SurfaceCoverageAreaTarget =
  | { readonly roomId: string }
  | { readonly zone: SurfaceCoverageZoneSpec };

export interface SurfaceCoverageTarget {
  /** Stable target identifier within this model (e.g. "cov-room-101"). */
  readonly id: string;
  /** Optional human-readable label for preview banners and refusals. */
  readonly label?: string;
  /** Confirmed area target: explicit room/space ID or explicit closed zone. */
  readonly target: SurfaceCoverageAreaTarget;
  /** Phase ID in which coverage is enforced (must be a live phase). */
  readonly phaseId: string;
  /** Explicitly selected finish element IDs whose union must cover the target. */
  readonly finishIds: readonly string[];
  /** Optional permanent exclusion polygons (mm, same plane as the target). */
  readonly exclusions?: readonly (readonly Vec2[])[];
  /** Total uncovered area allowed in mm². Defaults to 1 mm². */
  readonly toleranceMm2?: number;
}

export interface SurfaceCoverageConfirmation {
  /** Configured target id this confirmation applies to. */
  readonly targetId: string;
  /**
   * Content digest produced by evaluating this exact target and proposed final
   * finish geometry. Any change to the target or proposal invalidates it.
   */
  readonly digest: string;
  /**
   * Optional explicit exclusion polygons (mm, same plane) intentionally excluded
   * from the target for this proposal. When supplied, subtracting them from the
   * target must bring the remaining uncovered area within tolerance.
   */
  readonly exclusions?: readonly (readonly Vec2[])[];
  /** When true and `exclusions` are supplied, persist them onto the target record. */
  readonly persistExclusions?: boolean;
  /** Human-readable reason for the intentional exclusion or accepted gap. */
  readonly reason?: string;
}

const vec2Schema = z.object({
  x: z.number().finite().min(-1e9).max(1e9),
  y: z.number().finite().min(-1e9).max(1e9),
}).strict();

const ringSchema = z.array(vec2Schema).min(3).max(MAX_SURFACE_COVERAGE_CORNERS).readonly();

const idString = z.string().trim().min(1).max(ELEMENT_ID_MAX_LENGTH);

export const surfaceCoverageTargetSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(160).optional(),
  target: z.union([
    z.object({ roomId: idString }).strict(),
    z.object({
      zone: z.object({
        levelId: idString,
        outline: ringSchema,
        offsetMm: z.number().finite().min(-1e6).max(1e6).optional(),
      }).strict(),
    }).strict(),
  ]),
  phaseId: idString,
  finishIds: z.array(idString).min(1).max(MAX_SURFACE_COVERAGE_FINISHES).readonly(),
  exclusions: z.array(ringSchema).max(MAX_SURFACE_COVERAGE_EXCLUSIONS).readonly().optional(),
  toleranceMm2: z.number().finite().min(0).max(1e12).optional(),
}).strict();

export const surfaceCoverageConfirmationSchema = z.object({
  targetId: z.string().trim().min(1).max(120),
  digest: z.string().regex(CONTENT_DIGEST_RE, "Coverage confirmation digest must be a sha256 digest from coverage preview."),
  exclusions: z.array(ringSchema).max(MAX_SURFACE_COVERAGE_EXCLUSIONS).readonly().optional(),
  persistExclusions: z.boolean().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
}).strict();

function fnv1aHex(raw: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Deterministic organization record ID for a configured surface coverage target. */
export function surfaceCoverageTargetRecordId(targetId: string): ElementId {
  const slug = targetId.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "_").slice(0, 64);
  return asElementId(`org-cov-${slug}-${fnv1aHex(targetId)}`);
}
