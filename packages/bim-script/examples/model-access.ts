// SPDX-License-Identifier: Apache-2.0
// This script only prepares arguments. To run them, use the hosted connection.
// With no model yet, start directly at bim_script_reference({ search: "model-access" }).
// Send the reported arguments to bim_run_script. Review any proposed change
// and use bim_apply_output with its apply_with.args only after approval.
// Keep the same requestId and values for a creation retry. Check status again
// on the returned Main id before changing or removing company access.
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
      ],
    },
    modelId: { type: "text", label: "Main model id or new", default: "new", maxLength: 120 },
    requestId: { type: "text", label: "Unique creation request UUID", default: "", maxLength: 36 },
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
  run(ctx, { action, modelId, requestId, name, sample, organization, previous, grant }) {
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
    } else {
      ctx.report(label, branches.modelAccess(ctx, { action: "status" }, modelId));
    }
  },
});
