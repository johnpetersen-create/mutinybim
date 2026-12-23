import { z } from "zod";
import type { OccupantsBasis, Space } from "./types";

/**
 * Why a space's typed number of people stands in place of its use's table
 * count: who gave it, the reason in words, where it is written down and where
 * its approval stands. Kept beside `Space.occupants` and meaningless without
 * it: clearing the count clears its basis, and a different count drops the
 * reason given for the last one.
 */

/** Peers that read and store `Space.occupantsBasis`. A writer sends it only to a peer that lists it. */
export const SPACES_OCCUPANTS_BASIS_FEATURE = "spaces:occupants_basis";

export const OCCUPANTS_BASIS_SOURCES = ["owner_count", "statistical_data", "fixed_seats", "code_official", "engineer"] as const;
export type OccupantsBasisSource = (typeof OCCUPANTS_BASIS_SOURCES)[number];

export const OCCUPANTS_BASIS_SOURCE_LABELS: Readonly<Record<OccupantsBasisSource, string>> = {
  owner_count: "Owner's count",
  statistical_data: "Statistical data",
  fixed_seats: "Fixed seats",
  code_official: "Code official",
  engineer: "Engineer's judgment",
};

export const OCCUPANTS_APPROVAL_STATUSES = ["not_required", "required", "requested", "approved"] as const;
export type OccupantsApprovalStatus = (typeof OCCUPANTS_APPROVAL_STATUSES)[number];

export const OCCUPANTS_APPROVAL_LABELS: Readonly<Record<OccupantsApprovalStatus, string>> = {
  not_required: "Not required",
  required: "Required, not requested",
  requested: "Requested, not granted",
  approved: "Approved",
};

function realDate(text: string): boolean {
  const at = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
}

const words = (max: number) => z.string().trim().min(1).max(max);

export const occupantsApprovalSchema = z
  .object({
    status: z.enum(OCCUPANTS_APPROVAL_STATUSES),
    /** Who approved it, or whom it was asked of. */
    by: words(120).optional(),
    /** YYYY-MM-DD. */
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Write the date as YYYY-MM-DD").refine(realDate, "That date isn't on the calendar").optional(),
    /** Filled in by the command that records an approval (`withApprovedTableCount`); a value sent with one is ignored. */
    tablePeople: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((a) => a.status !== "approved" || a.by !== undefined, { message: "Say who approved it", path: ["by"] });

export const occupantsBasisSchema = z
  .object({
    source: z.enum(OCCUPANTS_BASIS_SOURCES),
    justification: words(600),
    /** Where it is written down: a letter, a seating plan, a study. */
    reference: words(300).optional(),
    approval: occupantsApprovalSchema.optional(),
  })
  .strict();

/** The stored basis of a space's typed count, or null: nothing typed, none stored, or a stored value this version can't read. */
export function occupantsBasisOf(space: Pick<Space, "occupants" | "occupantsBasis">): OccupantsBasis | null {
  if (space.occupants === undefined || space.occupantsBasis === undefined) return null;
  const parsed = occupantsBasisSchema.safeParse(space.occupantsBasis);
  return parsed.success ? parsed.data : null;
}

/**
 * The basis as it is stored: an approval carries the table count it was
 * recorded against, so a later, higher count can be told apart from the one
 * that was approved. `prior` is the basis the same count already had. An
 * approval sent back unchanged is not a new one, so it keeps what it had.
 */
export function withApprovedTableCount(basis: OccupantsBasis, prior: OccupantsBasis | undefined, tablePeople: number | null): OccupantsBasis {
  if (!basis.approval) return basis;
  const { tablePeople: _sent, ...approval } = basis.approval;
  if (approval.status !== "approved") return { ...basis, approval };
  const last = prior?.approval;
  const unchanged = last?.status === "approved" && last.by === approval.by && last.date === approval.date;
  const against = unchanged ? last.tablePeople : (tablePeople ?? undefined);
  return { ...basis, approval: against === undefined ? approval : { ...approval, tablePeople: against } };
}
