// SPDX-License-Identifier: Apache-2.0
// Run on hosted Main. Inspect status before choosing each step.
// When status says delegated, only the public company covers are available.
// Use the returned public UUID for both id and link, the current coverVersion,
// source auto or upload and consent true. Private snapshots stay separate.
// Save with a fresh requestId for each new snapshot. Reuse it only for retries.
// Give publish the private release id from status. Give withdraw that id and
// the public link UUID. After withdrawal read status again for the new id.
// For cover, use id, coverVersion and link from status (leave link blank for a
// private release). Use auto to regenerate or render with a saved PNG id.
// For a new PNG, see bim_script_reference({ search: "cover-upload" }).
// Stage it with host.cover-upload and pass the file UUID with source upload.
// When showcase.standingApproval is true, send apply_with.args unchanged
// without asking again. Otherwise show renderPreview for approval.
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
        { value: "cover", label: "Change the cover image" },
        { value: "publish", label: "Make the snapshot public" },
        { value: "withdraw", label: "Disable the public link and listings" },
      ],
    },
    requestId: { type: "text", label: "Unique save request UUID", default: "", maxLength: 36 },
    title: { type: "text", label: "Public title", default: "Sample building", maxLength: 100 },
    description: { type: "text", label: "Public description", default: "", maxLength: 400 },
    organization: { type: "text", label: "Company UUID (optional)", default: "", maxLength: 36 },
    slug: { type: "text", label: "Portfolio project slug (optional)", default: "", maxLength: 120 },
    file: { type: "text", label: "PDF id, PNG id or staged cover UUID", default: "", maxLength: 200 },
    coverVersion: { type: "text", label: "Current cover version from status", default: "", maxLength: 36 },
    source: {
      type: "choice", label: "Cover source", default: "render",
      choices: [
        { value: "render", label: "Saved PNG render or view" },
        { value: "upload", label: "Uploaded PNG preview" },
        { value: "auto", label: "Automatic model preview" },
      ],
    },
    id: { type: "text", label: "Release UUID from status", default: "", maxLength: 36 },
    link: { type: "text", label: "Current public link UUID", default: "", maxLength: 36 },
    listed: { type: "boolean", label: "List on the Mutiny BIM homepage", default: false },
    portfolio: { type: "boolean", label: "List in the company's public portfolio", default: false },
    consent: { type: "boolean", label: "I have permission to share this release or cover publicly", default: false },
  },
  run(ctx, { step, requestId, title, description, organization, slug, file, coverVersion, source, id, link, listed, portfolio, consent }) {
    if (step === "save") {
      rendering.showcaseRelease(ctx, {
        action: "save", requestId, title, description, slug,
        ...(organization ? { organization } : {}), ...(file ? { file } : {}),
      });
    } else if (step === "cover") {
      if (link && !consent) throw new Error("Confirm permission to change the public cover first.");
      rendering.showcaseRelease(ctx, {
        action: "cover", id, link: link || null, coverVersion, source: source === "auto" || source === "upload" ? source : "render",
        ...(file ? { file } : {}), ...(consent ? { consent: true } : {}),
      });
    } else if (step === "publish") {
      if (!consent) throw new Error("Confirm permission to publish this walk, cover and any drawings first.");
      rendering.showcaseRelease(ctx, { action: "publish", id, listed, portfolio, consent });
    } else if (step === "withdraw") {
      rendering.showcaseRelease(ctx, { action: "withdraw", id, link });
    } else {
      rendering.showcaseRelease(ctx, { action: "status" });
      ctx.report("Release status", "Use the hosted owner connection to inspect releases and public embeds.");
    }
  },
});
