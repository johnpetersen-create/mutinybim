// SPDX-License-Identifier: Apache-2.0
/** Read every hard clash of a model a page at a time, count them by element, then read one group's rows by id prefix. */
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    prefix: { type: "text", label: "Element ids that start with", default: "s604-" },
  },
  run(ctx, { prefix }) {
    const named = new Map<string, number>();
    let pages = 0;
    let read = 0;
    // The order is the same on every call, so each page carries on where the last one stopped.
    for (let offset: number | undefined = 0; offset !== undefined;) {
      const page = checks.clashReport(ctx, { types: ["hard"], scope: "all", maxFindings: 100, offset });
      pages += 1;
      for (const finding of page.findings ?? []) {
        read += 1;
        for (const id of finding.elementIds) named.set(id, (named.get(id) ?? 0) + 1);
      }
      offset = page.next_offset;
    }
    const most = [...named].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 5);
    ctx.report("Every hard clash", { read, pages, most: most.map(([id, clashes]) => ({ id, clashes })) });

    // The totals count only the rows that name one of these elements.
    const group = checks.clashReport(ctx, { types: ["hard"], scope: "all", idPrefix: prefix });
    ctx.report(`Naming ${prefix}...`, { total: group.total, pairs: group.findings?.map((f) => f.elementIds) });
  },
});
