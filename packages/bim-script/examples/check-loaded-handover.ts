// SPDX-License-Identifier: Apache-2.0
/** On G-456, compare declared handover times for the 400 kg CRATE-2. Reports positive overlap and then an instant change with no overlap. Changes nothing. These are declared inputs only. */
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check a crate handover between two supports." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const loadN = 400 * 9.81;
    for (const start of [4, 5]) {
      const input = {
        domain: [0, 10], loadN: [loadN, loadN],
        holders: [
          { id: "stand", engages: [0, 0], releases: [5, 5], capacityN: [4500, 4500] },
          { id: "forks", engages: [start, start], releases: [10, 10], capacityN: [4500, 4500] },
        ],
      } as const;
      const { witness } = await checks.loadedHandover(input);
      const { check } = await checks.loadedHandover(input, { witness });
      ctx.report("Forks engage at " + start + " s", check.accepted ? check.verdict : check.reason);
    }
  },
});
