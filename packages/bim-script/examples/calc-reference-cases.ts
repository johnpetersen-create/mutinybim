// SPDX-License-Identifier: Apache-2.0
/**
 * Which calcs have been checked against a value worked out another way.
 *
 * `ctx.calcs()` gives each calc's `references`: how many reference cases
 * compare it with a published worked example, a hand calculation shown step
 * by step, or another program, by kind. A calc with none says
 * `{ count: 0, kinds: {} }`. Tell the person which it is before they rely on
 * a result. A case shows agreement on one input, not that the calc is right
 * everywhere. The calc reference page has the same counts in its "Checked
 * against" column.
 *
 * Reads only the calc list (and the levels, the smallest read a script declares). Changes nothing.
 * Run it: `npm run example -- calc-reference-cases --showcase`.
 */
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "report",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const calcs = ctx.calcs();
    const checked = calcs.filter((c) => c.references.count > 0);
    ctx.label(`${checked.length} of ${calcs.length} calcs have a reference case`);
    ctx.report(
      "Checked against",
      checked.map((c) => ({ calc: c.id, domain: c.domain, cases: c.references.count, ...c.references.kinds })),
    );
    const byDomain = new Map<string, { calcs: number; checked: number }>();
    for (const c of calcs) {
      const row = byDomain.get(c.domain) ?? { calcs: 0, checked: 0 };
      row.calcs += 1;
      if (c.references.count > 0) row.checked += 1;
      byDomain.set(c.domain, row);
    }
    ctx.report("By domain", [...byDomain].sort(([a], [b]) => a.localeCompare(b)).map(([domain, row]) => ({ domain, ...row })));
    const manning = calcs.find((c) => c.id === "civil.manning_full_capacity");
    if (manning) ctx.report("Storm pipe capacity", manning.references.count > 0 ? `${manning.title}: ${manning.references.count} reference case(s)` : `${manning.title}: none yet`);
  },
});
