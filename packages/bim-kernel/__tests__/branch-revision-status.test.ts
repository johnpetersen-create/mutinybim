// SPDX-License-Identifier: Apache-2.0
import { branchRevisionStatus, branchRevisionStatusSchema, type BranchRef } from "../src";

const parent: BranchRef = {
  branchId: "trade", name: "Trade", modelId: "job~trade", baseModelId: "job", baseRevision: 3,
  createdAt: "2026-01-01T00:00:00Z", createdBy: "user", state: "open",
};
const child = { ...parent, branchId: "child", modelId: "job~child", parentBranchId: "trade", baseRevision: 20 };

it("reports both distances against the same pin, even when both heads have equal revision numbers", () => {
  expect(branchRevisionStatus(parent, 3, undefined, 3)).toMatchObject({ status: "current", ahead: 0, behind: 0 });
  expect(branchRevisionStatus(child, 25, parent, 20)).toMatchObject({ status: "ahead", ahead: 5, behind: 0 });
  expect(branchRevisionStatus(child, 20, parent, 25)).toMatchObject({ status: "behind", ahead: 0, behind: 5 });
  const status = branchRevisionStatus(child, 120, parent, 120);
  expect(branchRevisionStatusSchema.parse(status)).toMatchObject({ status: "diverged", ahead: 100, behind: 100 });
});

it("does not report missing, foreign or rewound histories as synchronized", () => {
  expect(branchRevisionStatus(child, undefined, parent, 20)).toMatchObject({ status: "unknown", ahead: null, behind: null });
  expect(branchRevisionStatus(child, 21, undefined, 20)).toMatchObject({ status: "unknown", parentRevision: null, parentBranchId: null });
  expect(branchRevisionStatus(child, 21, { ...parent, baseModelId: "other" }, 20)).toMatchObject({ status: "unknown", parentRevision: null });
  expect(branchRevisionStatus(child, 21, parent, 15)).toMatchObject({ status: "unknown", behind: null });
});

it("distinguishes ended branches, restacks, and children restricted to their parent", () => {
  const merged = { ...parent, state: "merged" as const };
  expect(branchRevisionStatus(merged, 21, undefined, 30)).toMatchObject({ status: "merged", ahead: null, behind: null });
  expect(branchRevisionStatus(child, 21, merged, 20)).toMatchObject({ status: "parent_merged", ahead: 1, behind: null });
  expect(branchRevisionStatus({ ...child, returnPolicy: "parent_only" }, 21, merged, 20))
    .toMatchObject({ status: "protected", parentOnly: true, behind: null });
  expect(branchRevisionStatus(child, 21, { ...parent, state: "closed" }, 20)).toMatchObject({ status: "parent_closed", behind: null });
});
