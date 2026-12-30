// SPDX-License-Identifier: Apache-2.0
// Run on hosted Main as the model owner. Inspect status before choosing each step.
// Save with a fresh requestId for each new snapshot. Reuse it only for retries.
// Give publish the private release id from status. Give withdraw that id and
// the public link UUID. After withdrawal read status again for the new id.
// Preview never publishes. Inspect the destinations and drawings before applying.
import { defineScript, rendering } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  notes: { publicNote: "Review one hosted showcase release operation." },
  parameters: {
    step: {
      type: "choice", label: "Step", default: "status",
      choices: [
        { value: "status", label: "Inspect releases" },
        { value: "save", label: "Save a private snapshot" },
        { value: "publish", label: "Make the snapshot public" },
        { value: "withdraw", label: "Disable the public link and listings" },
      ],
    },
    requestId: { type: "text", label: "Unique save request UUID", default: "", maxLength: 36 },
    title: { type: "text", label: "Public title", default: "Sample building", maxLength: 100 },
    description: { type: "text", label: "Public description", default: "", maxLength: 400 },
    organization: { type: "text", label: "Company UUID (optional)", default: "", maxLength: 36 },
    slug: { type: "text", label: "Portfolio project slug (optional)", default: "", maxLength: 120 },
    file: { type: "text", label: "Saved PDF id at this revision (optional)", default: "", maxLength: 200 },
    id: { type: "text", label: "Private release UUID", default: "", maxLength: 36 },
    link: { type: "text", label: "Current public link UUID", default: "", maxLength: 36 },
    listed: { type: "boolean", label: "List on the Mutiny BIM homepage", default: false },
    portfolio: { type: "boolean", label: "List in the company's public portfolio", default: false },
    consent: { type: "boolean", label: "I have permission to make this release public", default: false },
  },
  run(ctx, { step, requestId, title, description, organization, slug, file, id, link, listed, portfolio, consent }) {
    if (step === "save") {
      rendering.showcaseRelease(ctx, {
        action: "save", requestId, title, description, slug,
        ...(organization ? { organization } : {}), ...(file ? { file } : {}),
      });
    } else if (step === "publish") {
      if (!consent) throw new Error("Confirm permission to publish this walk and any drawings first.");
      rendering.showcaseRelease(ctx, { action: "publish", id, listed, portfolio, consent });
    } else if (step === "withdraw") {
      rendering.showcaseRelease(ctx, { action: "withdraw", id, link });
    } else {
      rendering.showcaseRelease(ctx, { action: "status" });
      ctx.report("Release status", "Use the hosted owner connection to inspect releases and public embeds.");
    }
  },
});
