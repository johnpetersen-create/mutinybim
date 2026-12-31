// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  COORDINATION_ASSIGNMENT_ROLES,
  COORDINATION_ASSIGNMENT_STATUSES,
  COORDINATION_PERMISSION_MODES,
  COORDINATION_SOURCE_KINDS,
  type CoordinationAssignment,
  type CoordinationDependency,
  type CoordinationNotice,
  type CoordinationPolicy,
  type CoordinationQuestionProposal,
} from "@permitzip/bim-kernel";

/** What `reads.coordination` brings into a script slice (#2793). */
export interface SliceCoordination {
  readonly policy: CoordinationPolicy;
  readonly cursorSeq: number;
  readonly latestSeq: number;
  readonly assignments: readonly CoordinationAssignment[];
  readonly dependencies: readonly CoordinationDependency[];
  readonly notices: readonly CoordinationNotice[];
  readonly proposals: readonly CoordinationQuestionProposal[];
  readonly decisions: readonly CoordinationQuestionProposal[];
}

const ownerSchema = z.looseObject({
  accountId: z.string().min(1),
  agentLabel: z.string().optional(),
  displayName: z.string().optional(),
});

const scopeSchema = z.looseObject({
  disciplines: z.array(z.string()).optional(),
  levelIds: z.array(z.string()).optional(),
  spaceIds: z.array(z.string()).optional(),
  elementIds: z.array(z.string()).optional(),
  zoneTags: z.array(z.string()).optional(),
});

const assignmentSchema: z.ZodType<CoordinationAssignment> = z.looseObject({
  id: z.string().min(1),
  seq: z.number().int().min(1),
  branchId: z.string().min(1),
  branchName: z.string().min(1),
  owner: ownerSchema,
  status: z.enum(COORDINATION_ASSIGNMENT_STATUSES),
  role: z.enum(COORDINATION_ASSIGNMENT_ROLES),
  summary: z.string(),
  scope: scopeSchema,
  claimedAt: z.string(),
  updatedAt: z.string(),
});

const fieldChange = z.looseObject({ field: z.string(), previous: z.unknown(), current: z.unknown() });

const dependencySchema: z.ZodType<CoordinationDependency> = z.looseObject({
  id: z.string().min(1),
  seq: z.number().int().min(1),
  branchId: z.string().min(1),
  branchName: z.string().min(1),
  owner: ownerSchema,
  assignmentId: z.string().optional(),
  source: z.enum(["declared", "automatic"]),
  target: z.looseObject({
    elementId: z.string().min(1),
    fields: z.array(z.string()).optional(),
    sourceBranchId: z.string().optional(),
  }),
  dependentElementIds: z.array(z.string()).optional(),
  assumption: z.string(),
  baseline: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(["active", "stale", "resolved"]),
  differences: z.array(z.looseObject({
    sourceBranchId: z.string(), sourceBranchName: z.string(), changes: z.array(fieldChange),
  })).optional(),
  unchecked: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const noticeSchema: z.ZodType<CoordinationNotice> = z.looseObject({
  id: z.string().min(1),
  seq: z.number().int().min(1),
  createdAt: z.string(),
  kind: z.enum(["dependency_changed", "inferred_impact", "assignment_overlap", "question_proposed", "question_decided"]),
  sourceBranchId: z.string().min(1),
  sourceBranchName: z.string().min(1),
  sourceRevision: z.number().int().min(0).optional(),
  targetBranchId: z.string().optional(),
  targetAssignmentId: z.string().optional(),
  targetDependencyId: z.string().optional(),
  elementId: z.string().optional(),
  elementMark: z.string().optional(),
  elementKind: z.string().optional(),
  changes: z.array(fieldChange).optional(),
  summary: z.string(),
  assumption: z.string().optional(),
  inferred: z.boolean().optional(),
  reason: z.string().optional(),
  questionProposalId: z.string().optional(),
});

const proposalSchema: z.ZodType<CoordinationQuestionProposal> = z.looseObject({
  id: z.string().min(1),
  seq: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  questionId: z.string().min(1),
  questionNumber: z.string().optional(),
  questionBranchId: z.string().optional(),
  sourceBranchId: z.string().min(1),
  sourceBranchName: z.string().min(1),
  proposedBy: ownerSchema,
  proposedAnswer: z.string(),
  sources: z.array(z.looseObject({
    kind: z.enum(COORDINATION_SOURCE_KINDS),
    title: z.string(),
    reference: z.string(),
    excerpt: z.string().optional(),
    restricted: z.boolean().optional(),
  })),
  status: z.enum(["pending_confirmation", "confirmed", "rejected"]),
  confirmedBy: z.looseObject({
    accountId: z.string(),
    displayName: z.string().optional(),
    at: z.string(),
    note: z.string().optional(),
  }).optional(),
});

export const sliceCoordinationSchema: z.ZodType<SliceCoordination> = z.looseObject({
  policy: z.looseObject({
    assignments: z.enum(COORDINATION_PERMISSION_MODES),
    dependencies: z.enum(COORDINATION_PERMISSION_MODES),
    questionProposals: z.enum(COORDINATION_PERMISSION_MODES),
    allowInferredNotices: z.boolean(),
  }),
  cursorSeq: z.number().int().min(0),
  latestSeq: z.number().int().min(0),
  assignments: z.array(assignmentSchema).max(500),
  dependencies: z.array(dependencySchema).max(2000),
  notices: z.array(noticeSchema).max(2000),
  proposals: z.array(proposalSchema).max(500),
  decisions: z.array(proposalSchema).max(500),
});
