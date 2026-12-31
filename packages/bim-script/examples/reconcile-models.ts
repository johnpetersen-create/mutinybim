// SPDX-License-Identifier: Apache-2.0
import { branches, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["wall", "column", "space"] },
  parameters: {},
  run(ctx) {
    const source = [
      { kind: "wall", id: "incoming-screen", start: { x: 528000, y: -520000 }, end: { x: 530000, y: -520000 } },
      { kind: "column", id: "incoming-post", position: { x: 531000, y: -520000 } },
    ];
    ctx.report("Candidate matches", branches.reconcile(ctx, source));
  },
});
