// SPDX-License-Identifier: Apache-2.0
/** Check branch revisions before deciding whether to rebase. On Showcase, see G-712.
 * To check another page, set reads.branchStatus to up to 16 branch ids from branches.list.
 * Read-only: npm run example -- branch-status
 */
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { branchStatus: true },
  notes: { publicNote: "Compare each branch to its own parent using current revisions." },
  run(ctx) {
    const all = branches.list(ctx);
    const rows = branches.status(ctx);
    if (!rows) {
      ctx.report("Branch revisions", "Status unavailable on this host.");
      return;
    }
    ctx.report("Branch revisions", {
      rows: rows.map(row => ({ name: all.find(b => b.id === row.branchId)?.name, ...row })),
      remaining: all.filter(b => !rows.some(row => row.branchId === b.id)).map(b => b.id),
    });
  },
});
