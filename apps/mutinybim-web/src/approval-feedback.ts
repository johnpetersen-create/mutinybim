import type { ScriptReviewFeedback } from "@permitzip/bim-mcp";
import { approvalPlanEvidence, PLAN_VIEW_HEIGHT, PLAN_VIEW_WIDTH, type ApprovalPlanEvidence } from "./approval-plan";
import type { PendingApproval } from "./assistant-approvals";

export const REVIEW_NOTE_LIMIT = 800;

export interface RequestedPlanReview extends ApprovalPlanEvidence {
  /** Authenticated OAuth grant that requested this review, never a browser-supplied recipient. */
  readonly recipientGrant: string;
  /** The script run it asks for (`approvalWork`). Absent on requests kept by an older version. */
  readonly work?: string;
}

export interface ReturnedPlanReview {
  readonly format: "script-plan-returned/v1";
  readonly recipientGrant: string;
  readonly feedback: ScriptReviewFeedback;
}

export function requestedPlanReview(value: unknown): RequestedPlanReview | undefined {
  const plan = approvalPlanEvidence(value);
  return plan && "recipientGrant" in plan && typeof plan.recipientGrant === "string" && plan.recipientGrant ? plan as RequestedPlanReview : undefined;
}

export function returnedPlanReview(value: unknown): ReturnedPlanReview | undefined {
  if (!value || typeof value !== "object" || !("format" in value) || value.format !== "script-plan-returned/v1") return undefined;
  const row = value as ReturnedPlanReview;
  return typeof row.recipientGrant === "string" && row.recipientGrant && typeof row.feedback?.note === "string" && row.feedback.note.length <= REVIEW_NOTE_LIMIT ? row : undefined;
}

/** No model edit or script input. One note and an optional point on the checked plan canvas. */
export function readReviewFeedback(item: PendingApproval, form: URLSearchParams): ScriptReviewFeedback | string {
  const review = item.kind === "retry" && item.state === "waiting" ? requestedPlanReview(item.landing) : undefined;
  if (!review) return "This request is not waiting for plan feedback.";
  const note = form.get("note")?.trim() ?? "";
  if (!note || note.length > REVIEW_NOTE_LIMIT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(note)) return `Enter a review note of 1 to ${REVIEW_NOTE_LIMIT} characters.`;
  const panel = form.get("panel") ?? "", x = form.get("pin_x") ?? "", y = form.get("pin_y") ?? "";
  const core = { approval_id: item.id, model_id: item.modelId, base_revision: review.baseRevision, note };
  if (!panel && !x && !y) return core;
  const within = (raw: string, limit: number) => /^\d{1,3}$/.test(raw) && Number(raw) <= limit;
  const place = within(panel, review.plan.panels.length - 1) ? review.plan.panels[Number(panel)] : undefined;
  if (!place || !within(x, PLAN_VIEW_WIDTH) || !within(y, PLAN_VIEW_HEIGHT)) return "Choose a level and a point inside the shown plan, or clear the pin.";
  const px = Number(x), py = Number(y);
  const basis = place.worldBasis;
  const model_mm = basis ? {
    x: Number((basis.centerXmm + (px - PLAN_VIEW_WIDTH / 2) * basis.mmPerUnit).toFixed(2)),
    y: Number((basis.centerYmm - (py - PLAN_VIEW_HEIGHT / 2) * basis.mmPerUnit).toFixed(2)),
  } : undefined;
  return { ...core, pin: { panel: Number(panel), level: place.level, x: px, y: py, ...(model_mm ? { model_mm } : {}) } };
}
