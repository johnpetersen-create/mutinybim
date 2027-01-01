// SPDX-License-Identifier: Apache-2.0
import type { PieceDesign, PieceRevision } from "./fabrication-from-model";
export const DESIGN_LABELS: Readonly<Record<PieceDesign, string>> = { passes: "PASSES", fails: "FAILS", stale: "STALE", open: "OPEN", none: "NO DESIGN" };
export const REVISION_LABELS: Readonly<Record<PieceRevision, string>> = { not_issued: "not issued", issued: "as issued", new: "NEW", changed_count: "COUNT CHANGED", changed_holes: "HOLES CHANGED" };
