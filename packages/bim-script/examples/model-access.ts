// SPDX-License-Identifier: Apache-2.0
// This script only prepares arguments. To run them, use the hosted connection.
// With no model yet, start directly at bim_script_reference({ search: "model-access" }).
// Send the reported arguments to bim_run_script. Review any proposed change
// and use bim_apply_output with its apply_with.args only after approval.
// Run status on "new" to see the first 100 modelAccess.companyModels.
// Before creating, check the default. With no options the host chooses your
// only company, asks you to choose among several, or uses personal if none.
// Use ownership "company" and the company UUID to choose a company explicitly.
// A personal model can be shared by setting organization and grant together.
// Read companyStatus on Main before adopting a personal model into an eligible
// company or changing access. Only the owning organization’s owner and admins
// manage company models. Use companyShare for a partner company and
// personalShare with recipientId and grantId for an existing direct share.
// After accepting a direct share, a partner owner or admin can use offerCompany.
// Read companyStatus for modelAccess.directGrantId and organizations[].canOffer.
// Use that grantId, the eligible organization ID and active true to offer it.
// Use active false to withdraw. Existing access stays until companyShare changes it.
// On "new" read status for modelAccess.organizations. For ownerSettings use
// the organization ID, an existing owner from owners as primaryOwnerId,
// settingsVersion as previousVersion and the desired ownerRecovery flag.
// Only an operator-enabled organization can enable direct recovery. Changing
// the primary contact preserves model custody and existing owner roles.
// For a legacy project shared for editing at creation, check recoveries and
// moreRecoveries in status on "new", then read recoveryStatus on the project Main.
// With canRequest, use requestRecovery with organization and ownerId from the
// row and a one-line reason (10 to 500 characters). If it exceeds the 400-character
// input limit, put the last characters in reasonContinued. Requesting or approving
// attests your authority to recover this company work. The audit is permanent.
// With canRecover, recoverCompany transfers control on personal approval.
// Use organization, ownerId, reason and settingsVersion from a fresh check.
// If a request is listed, copy requestId into previousRequest. This action
// withdraws your own pending request and keeps creator attribution and shares.
// The requestRecovery workflow needs two owners, including the custodian.
// With canDecide, use decideRecovery with organization and requestId to approve
// or decline within seven days. The requester can cancel with canCancel.
// Run forkStatus on the original Main. To ask for an independent copy, set
// action to requestFork with modelAccess.grantId and the current revision.
// Use forkRequests with modelId "new" for your incoming and outgoing requests.
// Read modelAccess.requests and check modelAccess.moreRequests.
// Check forkStatus again. The recipient can cancelForkRequest from forkRequest.
// The owner can approveForkRequest or declineForkRequest from shares[].forkRequest.
// Use the pending request's requestId and revision for each of those actions.
// After approval the recipient still needs to fork with permissionId and a fresh
// requestId. Keep the same requestId and values for a creation or fork retry.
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
        { value: "ownerSettings", label: "Set the primary owner and recovery policy" },
        { value: "recoverCompany", label: "Recover a company model directly on approval" },
        { value: "companyStatus", label: "Check ownership, eligible companies and shares" },
        { value: "recoveryStatus", label: "Check recovery of an older company project" },
        { value: "requestRecovery", label: "Request company recovery and attest authority" },
        { value: "decideRecovery", label: "Approve, decline or cancel a recovery request" },
        { value: "adoptCompany", label: "Move my personal model to a company" },
        { value: "share", label: "Share a personal model with a company" },
        { value: "offerCompany", label: "Offer or withdraw my company as a sharing target" },
        { value: "companyShare", label: "Manage access for a partner company" },
        { value: "personalShare", label: "Change or remove an existing direct share" },
        { value: "invite", label: "Invite one person to this model" },
        { value: "outgoing", label: "Check invitations sent for this model" },
        { value: "cancelInvite", label: "Cancel a pending invitation" },
        { value: "inbox", label: "List invitations to my account" },
        { value: "answerInvite", label: "Accept or decline an invitation" },
        { value: "forkRequests", label: "List my incoming and outgoing fork requests" },
        { value: "forkStatus", label: "Check fork requests, permission or upstream changes" },
        { value: "requestFork", label: "Ask the owner to allow a fork" },
        { value: "cancelForkRequest", label: "Cancel my fork request" },
        { value: "approveForkRequest", label: "Approve a fork request for this revision" },
        { value: "declineForkRequest", label: "Decline a fork request" },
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
    primaryOwnerId: { type: "text", label: "Existing owner ID from status", default: "", maxLength: 120 },
    ownerRecovery: { type: "boolean", label: "Allow direct owner recovery where available", default: false },
    previousVersion: { type: "text", label: "Settings version UUID from status", default: "", maxLength: 36 },
    settingsVersion: { type: "text", label: "Settings version UUID from recoveryStatus", default: "", maxLength: 36 },
    previousRequest: { type: "text", label: "Latest recovery request UUID, if present", default: "", maxLength: 36 },
    ownerId: { type: "text", label: "Original owner ID from recoveryStatus", default: "", maxLength: 120 },
    reason: { type: "text", label: "Why the company owns this work (at least 10 characters, one line)", default: "", maxLength: 400 },
    reasonContinued: { type: "text", label: "Optional continuation after 400 characters", default: "", maxLength: 100 },
    decision: {
      type: "choice", label: "Recovery decision", default: "choose",
      choices: [
        { value: "choose", label: "Choose a decision" },
        { value: "approve", label: "Approve and attest authority" },
        { value: "decline", label: "Decline" },
        { value: "cancel", label: "Cancel my request" },
      ],
    },
    requestId: { type: "text", label: "Pending request UUID, or a fresh UUID for a new copy or model", default: "", maxLength: 36 },
    revision: { type: "number", label: "Main, request or permission revision from forkStatus", default: -1 },
    recipientId: { type: "text", label: "Recipient ID from companyStatus or forkStatus", default: "", maxLength: 120 },
    grantId: { type: "text", label: "Direct share ID from companyStatus or forkStatus", default: "", maxLength: 120 },
    permissionId: { type: "text", label: "Fork permission UUID for a recipient copy or stop", default: "", maxLength: 36 },
    name: { type: "text", label: "New model name", default: "Sample building", maxLength: 120 },
    sample: { type: "boolean", label: "Start with a sample building", default: false },
    ownership: {
      type: "choice", label: "New model owner", default: "automatic",
      choices: [
        { value: "automatic", label: "Use account default" },
        { value: "personal", label: "Personal" },
        { value: "company", label: "Company" },
      ],
    },
    active: { type: "boolean", label: "Offer my company (turn off to withdraw the offer)", default: true },
    organization: { type: "text", label: "Company UUID from status, companyStatus or recoveryStatus", default: "", maxLength: 36 },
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
    email, role, invitationId, answer, ownership, active, ownerId, reason, reasonContinued, decision,
    primaryOwnerId, ownerRecovery, previousVersion, settingsVersion, previousRequest }) {
    const label = "Arguments for hosted bim_run_script";
    if (grant !== "none" && grant !== "view" && grant !== "edit") throw new Error("Choose a grant.");
    if (action === "create") {
      if (ownership !== "automatic" && ownership !== "personal" && ownership !== "company") throw new Error("Choose the model owner.");
      ctx.report(label, branches.modelAccess(ctx, {
        action, requestId, name, start: sample ? "sample" : "blank",
        ...(ownership === "automatic" ? {} : { ownership }),
        ...(organization ? { organization } : {}),
        ...(grant === "none" ? {} : { grant }),
      }, modelId));
    } else if (action === "ownerSettings") {
      ctx.report(label, branches.modelAccess(ctx, {
        action, organization, primaryOwnerId, ownerRecovery, previousVersion,
      }, modelId));
    } else if (action === "recoverCompany") {
      ctx.report(label, branches.modelAccess(ctx, {
        action, organization, ownerId, reason: reason + reasonContinued, settingsVersion,
        ...(previousRequest ? { previousRequest } : {}),
      }, modelId));
    } else if (action === "requestRecovery") {
      ctx.report(label, branches.modelAccess(ctx, { action, organization, ownerId, reason: reason + reasonContinued }, modelId));
    } else if (action === "decideRecovery") {
      if (decision !== "approve" && decision !== "decline" && decision !== "cancel") throw new Error("Choose approve, decline or cancel.");
      ctx.report(label, branches.modelAccess(ctx, { action, organization, requestId, decision }, modelId));
    } else if (action === "adoptCompany") {
      ctx.report(label, branches.modelAccess(ctx, { action, organization }, modelId));
    } else if (action === "offerCompany") {
      ctx.report(label, branches.modelAccess(ctx, { action, organization, grantId, active }, modelId));
    } else if (action === "personalShare") {
      if (previous !== "view" && previous !== "edit") throw new Error("Check current direct access.");
      ctx.report(label, branches.modelAccess(ctx, { action, recipientId, grantId, previous, grant }, modelId));
    } else if (action === "share" || action === "companyShare") {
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
    } else if (action === "companyStatus" || action === "recoveryStatus" || action === "forkStatus" || action === "forkRequests" || action === "inbox" || action === "outgoing") {
      ctx.report(label, branches.modelAccess(ctx, { action }, modelId));
    } else if (action === "requestFork") {
      ctx.report(label, branches.modelAccess(ctx, { action, grantId, revision }, modelId));
    } else if (action === "cancelForkRequest" || action === "approveForkRequest" || action === "declineForkRequest") {
      ctx.report(label, branches.modelAccess(ctx, { action, requestId, revision }, modelId));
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
