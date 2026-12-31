// SPDX-License-Identifier: Apache-2.0
// On hosted Main, supply a fresh UUID to propose a link. A preview never grants access.
import { defineScript, rendering } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Inspect a guest view or request a project meeting link." },
  reads: { all: true },
  parameters: {
    requestId: { type: "text", label: "New booking request UUID", default: "", maxLength: 36 },
    revoke: { type: "text", label: "Or retire this link ID", default: "", maxLength: 36 },
    title: { type: "text", label: "Meeting title", default: "Project review", maxLength: 90 },
    preview: { type: "boolean", label: "Include current and future guest views", default: false },
  },
  run(ctx, { requestId, revoke, title, preview }) {
    if (revoke) rendering.meetingLink(ctx, {action:"revokeMeetingLink", id:revoke});
    else if (requestId) rendering.meetingLink(ctx, {action:"meetingLink", requestId, title, preview});
    else {
      const { revision, startViewId, records, shapes, omitted } = rendering.showcaseSnapshot(ctx);
      ctx.report("Meeting preview", { revision, startViewId, records, shapes, omitted });
    }
  },
});
