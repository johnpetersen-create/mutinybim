// SPDX-License-Identifier: Apache-2.0
/**
 * Read the coordination findings grouped by rule and level, then page through
 * every finding of one group: the first page, and the next one from its `next`.
 * On the Showcase it pages through the hard clashes on Level 2 (sheet G-957
 * prints the same first page live); on a new model it lays out three crossing
 * ducts first, so that group has three findings. It changes nothing it reads.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {
    rule: { type: "text", label: "Rule", default: "clash-hard" },
    level: { type: "text", label: "Level", default: "Level 2" },
    limit: { type: "number", label: "Findings per page", default: 2, min: 1, max: 50, step: 1 },
  },
  run(ctx, { rule, level, limit }) {
    ctx.note({ publicNote: "Reads the grouped coordination findings and two pages of one rule on one level." });
    if (!ctx.model.levels().some((l) => l.name === level)) {
      // A new model: three supply ducts crossed by one return duct, on the level asked for.
      const on = building.level(ctx, { name: level, elevation: units.ft(12) });
      const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
      const size = routes.rect(units.in(20), units.in(12));
      for (const y of [6, 12, 18]) {
        routes.along(ctx, { level: on, domain: "duct", size, system: { id: `supply-${y}`, kind: "supply_air" }, height: units.ft(9), points: [at(2, y), at(28, y)] });
      }
      routes.along(ctx, { level: on, domain: "duct", size, system: { id: "return", kind: "return_air" }, height: units.ft(9), points: [at(15, 2), at(15, 22)] });
    }

    const group = { rule, level };
    const grouped = checks.groupedClashReport(ctx, { page: { group, limit, includeNext: true } });
    ctx.report("Groups", {
      total: grouped.total,
      groups: grouped.groups.map((g) => ({ rule: g.rule, level: g.level, count: g.count })),
      notListed: grouped.omittedGroups,
    });

    const first = grouped.page;
    if (first?.status !== "available") return ctx.report("First page", first);
    ctx.report("First page", { total: first.total, ids: first.findings.map((f) => f.id), more: first.next !== undefined });
    if (!first.next) return;
    // The cursor holds the revision and the last finding read, so this page carries on exactly where the first stopped.
    // Larger pages need a separate request.
    const second = grouped.nextPage ?? checks.groupedClashReport(ctx, { page: { group, limit, after: first.next } }).page;
    if (second?.status !== "available") return ctx.report("Second page", second);
    ctx.report("Second page", { offset: second.offset, ids: second.findings.map((f) => f.id), more: second.next !== undefined });
  },
});
