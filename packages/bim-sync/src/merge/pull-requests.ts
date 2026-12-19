/** Wire contract for the model's own merge records. The host supplies identity,
 * effective permissions, checks and the exact reviewed revisions. */
import type { PullRules } from "@permitzip/bim-kernel";
export type { PullRule, PullRules } from "@permitzip/bim-kernel";

export interface PullPerson { id: string; name: string }
export interface PullAnchor {
  kind: "element" | "sheet" | "view" | "revision";
  id: string;
  revision: number;
  label?: string;
}
export interface PullComment {
  recipients?: PullPerson[];
  purpose?: "request_review" | "finding";
  id: string;
  author: PullPerson;
  agent?: PullPerson;
  body: string;
  createdAt: string;
}
export interface PullThread {
  id: string;
  anchor?: PullAnchor;
  resolved: boolean;
  comments: PullComment[];
}
export interface PullEvent {
  id: string;
  author: PullPerson;
  agent?: PullPerson;
  kind: string;
  body: string;
  createdAt: string;
  branchHead: number;
  mainHead: number;
}
export interface PullChecks {
  revision: number;
  complete: boolean;
  total: number;
  words: string;
  counts: { error: number; warning: number; info: number };
  top: readonly {
    check: string;
    severity: string;
    rule: string;
    message: string;
    elementIds: readonly string[];
    sheet?: string;
    level?: string;
  }[];
}
export interface PullRequestView {
  id: string;
  number: number;
  proposalId: string;
  title: string;
  body: string;
  status: "draft" | "open" | "merged" | "closed";
  version: number;
  author: PullPerson;
  createdAt: string;
  updatedAt: string;
  branchId: string;
  branchName: string;
  targetId: string | null;
  targetName: string;
  branchHead: number;
  mainHead: number;
  baseRevision: number;
  elementIds: string[];
  requestedReviewerIds?: string[];
  reviewers: (PullPerson & { state: "pending" | "approved" | "changes_requested" })[];
  checks: PullChecks | null;
  blockers: string[];
  threads: PullThread[];
  events: PullEvent[];
  canMerge: boolean;
  canReview: boolean;
  canManage: boolean;
  canComment: boolean;
}
export interface PullRequestResult {
  viewerId: string;
  canConfigure: boolean;
  rules?: PullRules;
  candidates: PullPerson[];
  pulls: PullRequestView[];
  pull?: PullRequestView;
}
interface Versioned { id: string; version: number }
export type PullRequestAction =
  | { action: "pullList" }
  | { action: "pullGet"; id: string }
  | { action: "pullRules"; rules: PullRules }
  | { action: "pullCreate"; branchId: string; title: string; body: string; draft: boolean; reviewerIds: string[]; branchHead: number; mainHead: number }
  | (Versioned & { action: "pullEdit"; title?: string; body?: string; reviewerIds?: string[] })
  | (Versioned & { action: "pullTransition"; event: "ready" | "draft" | "close" | "reopen" | "refresh" })
  | (Versioned & { action: "pullComment"; purpose?: "request_review" | "finding"; body: string; threadId?: string; anchor?: PullAnchor })
  | (Versioned & { action: "pullResolve"; threadId: string; resolved: boolean })
  | (Versioned & { action: "pullReview"; decision: "approved" | "changes_requested"; note?: string });
export interface PullRequestPort {
  request(action: PullRequestAction): Promise<PullRequestResult>;
}
