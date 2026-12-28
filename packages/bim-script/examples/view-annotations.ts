// SPDX-License-Identifier: Apache-2.0
// Read stored annotations, not automatically generated graphics or sheet overlaps.
// On Showcase the default is the floor plan placed on A-101. Pass sheet-a101
// instead to list the notes on the paper itself. A busy view lists in pages:
// `count` is the total, and `next` is the `start` for the next page (null at the end).
import { defineScript } from "@permitzip/bim-script";

// Limit both the count and the serialized size. Leave 2 KiB for the owner ID and report fields.
const MAX_PAGE = 100;

export default defineScript({
  kind: "layout",
  reads: { kinds: ["view", "sheet", "drawing_item"] },
  parameters: {
    owner: { type: "text", label: "Exact view or sheet ID", default: "view-plan-l1" },
    start: { type: "number", label: "First item to list (0 is the first)", default: 0, min: 0 },
    page_size: { type: "number", label: `Items per page, at most ${MAX_PAGE}`, default: MAX_PAGE, min: 1, max: MAX_PAGE },
  },
  run(ctx, values) {
    const ownerId = String(values.owner).trim();
    const owner = ctx.model.find(ownerId);
    if (!owner || (owner.kind !== "view" && owner.kind !== "sheet")) {
      ctx.report("Annotations", { status: "owner_unavailable", ownerId });
      return;
    }
    const all = ctx.model.ofKind("drawing_item").filter(item => item.ownerId === owner.id && !item.deleted);
    const start = Math.max(0, Math.floor(Number(values.start) || 0));
    const size = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(values.page_size) || MAX_PAGE)));
    const items = [];
    let remaining = 14 * 1024;
    for (const { id, shape } of all.slice(start, start + size)) {
      const item = { id, shape };
      // Count the escaped JSON. A non-ASCII UTF-16 code unit takes at most three UTF-8 bytes.
      const json = JSON.stringify(item);
      let bytes = json.length + 1;
      for (let i = 0; i < json.length; i++) if (json.charCodeAt(i) > 127) bytes += 2;
      if (bytes > remaining) break;
      remaining -= bytes;
      items.push(item);
    }
    const next = start + items.length < all.length ? start + items.length : null;
    ctx.report("Annotations", { status: "listed", ownerId, kind: owner.kind, count: all.length, start, next, items });
  },
});
