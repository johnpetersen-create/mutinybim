// SPDX-License-Identifier: Apache-2.0
// This script only prepares arguments. To run them, use the hosted connection.
// With no model yet, start directly at bim_script_reference({ search: "model-access" }).
// Send the reported arguments to bim_run_script. Review any proposed change
// and use bim_apply_output with its apply_with.args only after approval.
// Keep the same requestId and values for a creation or fork retry. Use forkStatus
// on the source Main first. A recipient must supply the permission for that revision.
// Run forkStatus again on your copy to read modelAccess.upstream. Compare the
// original revision and latest Main head. Neither model changes in this check.
// Owners use outgoing on Main. Recipients use inbox with modelId "new".
// Choose an invitationId from that account's response. Never paste an invitation link.
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  notes: { publicNote: "Prepare a hosted model request without changing access." },
  parameters: {
    action: {
      type: "choice", label: "Request", default: "status",
      choices: [
        { value: "status", label: "List companies or check current access" },
        { value: "create", label: "Create a model" },
        { value: "share", label: "Change or remove company access" },
        { value: "invite", label: "Invite one person to this model" },
        { value: "outgoing", label: "Check invitations sent for this model" },
        { value: "cancelInvite", label: "Cancel a pending invitation" },
        { value: "inbox", label: "List invitations to my account" },
        { value: "answerInvite", label: "Accept or decline an invitation" },
        { value: "forkStatus", label: "Check fork permission or upstream changes" },
        { value: "allowFork", label: "Allow a person to keep an independent copy" },
        { value: "stopFork", label: "Stop future forks for this person" },
        { value: "fork", label: "Make a private copy in My models" },
      ],
    },
    modelId: { type: "text", label: "Main model id or new", default: "new", maxLength: 120 },
    email: { type: "text", label: "Email of the person to invite", default: "", maxLength: 254 },
    role: {
      type: "choice", label: "Access after acceptance", default: "view",
      choices: [{ value: "view", label: "View" }, { value: "edit", label: "Edit" }],
    },
    invitationId: { type: "text", label: "Invitation UUID from inbox or outgoing", default: "", maxLength: 36 },
    answer: {
      type: "choice", label: "Reply to this invitation", default: "choose",
      choices: [{ value: "choose", label: "Choose a reply" }, { value: "accept", label: "Accept" }, { value: "decline", label: "Decline" }],
    },
    requestId: { type: "text", label: "Creation or fork request UUID", default: "", maxLength: 36 },
    revision: { type: "number", label: "Main revision or permission revision from forkStatus", default: -1 },
    recipientId: { type: "text", label: "Recipient ID from forkStatus", default: "", maxLength: 120 },
    grantId: { type: "text", label: "Direct share ID from forkStatus", default: "", maxLength: 120 },
    permissionId: { type: "text", label: "Fork permission UUID for a recipient copy or stop", default: "", maxLength: 36 },
    name: { type: "text", label: "New model name", default: "Sample building", maxLength: 120 },
    sample: { type: "boolean", label: "Start with a sample building", default: false },
    organization: { type: "text", label: "Company UUID from status", default: "", maxLength: 36 },
    previous: {
      type: "choice", label: "Current access from status", default: "none",
      choices: [{ value: "none", label: "None" }, { value: "view", label: "View" }, { value: "edit", label: "Edit" }],
    },
    grant: {
      type: "choice", label: "Requested access", default: "none",
      choices: [{ value: "none", label: "None" }, { value: "view", label: "View" }, { value: "edit", label: "Edit" }],
    },
  },
  run(ctx, { action, modelId, requestId, name, sample, organization, previous, grant, revision, recipientId, grantId, permissionId,
    email, role, invitationId, answer }) {
    const label = "Arguments for hosted bim_run_script";
    if (grant !== "none" && grant !== "view" && grant !== "edit") throw new Error("Choose a grant.");
    if (action === "create") {
      if (organization && grant === "none") throw new Error("Choose view or edit to share with this company.");
      ctx.report(label, branches.modelAccess(ctx, {
        action, requestId, name, start: sample ? "sample" : "blank",
        ...(grant === "none" ? {} : { organization, grant }),
      }, modelId));
    } else if (action === "share") {
      if (previous !== "none" && previous !== "view" && previous !== "edit") throw new Error("Check current access.");
      ctx.report(label, branches.modelAccess(ctx, { action, organization, previous, grant }, modelId));
    } else if (action === "invite") {
      if (role !== "view" && role !== "edit") throw new Error("Choose view or edit for this person.");
      ctx.report(label, branches.modelAccess(ctx, { action, email, role }, modelId));
    } else if (action === "cancelInvite") {
      ctx.report(label, branches.modelAccess(ctx, { action, invitationId }, modelId));
    } else if (action === "answerInvite") {
      if (answer !== "accept" && answer !== "decline") throw new Error("Choose whether to accept or decline this invitation.");
      ctx.report(label, branches.modelAccess(ctx, { action, invitationId, answer }, modelId));
    } else if (action === "forkStatus" || action === "inbox" || action === "outgoing") {
      ctx.report(label, branches.modelAccess(ctx, { action }, modelId));
    } else if (action === "allowFork") {
      ctx.report(label, branches.modelAccess(ctx, { action, recipientId, grantId, revision }, modelId));
    } else if (action === "stopFork") {
      ctx.report(label, branches.modelAccess(ctx, { action, recipientId, grantId, revision, permissionId }, modelId));
    } else if (action === "fork") {
      ctx.report(label, branches.modelAccess(ctx, {
        action, name, requestId, revision, ...(permissionId ? { permissionId } : {}),
      }, modelId));
    } else {
      ctx.report(label, branches.modelAccess(ctx, { action: "status" }, modelId));
    }
  },
});
