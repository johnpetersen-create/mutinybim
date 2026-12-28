// SPDX-License-Identifier: Apache-2.0
/**
 * Whole services past wood framing, two trades in one change: a branched cold
 * water main with its risers, and a sloped drain with its own branch.
 *
 * 1. The IRC Code of Record. A model with none gets a SAMPLE IRC 2021 record.
 * 2. A 2x10 floor on two walls.
 * 3. A water main across the joists' bottom edge, with a riser at each end and
 *    a branch, and a drain that nicks them on its way out.
 * 4. Ask for ways to take both past the framing together
 *    (structural.suggestNetworkRoutes). That changes nothing: a person picks.
 * 5. Set `use_route` to a rank to put that way in the preview, read again.
 * 6. Pipes and ducts of any linked IFC file near this framing
 *    (structural.linkedServiceContacts). Read only.
 *
 * Run it: `npm run example -- wood-network-routes`.
 */
import { building, defineScript, routes, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const [X0, Y0] = [1500, -560];
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true, linked: true },
  parameters: { use_route: { type: "number", label: "Way to use, by rank (0: none)", default: 0, min: 0, max: 5 } },
  notes: { publicNote: "Frame a small wood floor, run a branched water main and a drain that cut its joists, and suggest ways to move both together, on SAMPLE values." },
  run(ctx, values) {
    const isIrc = (d: unknown) => typeof d === "object" && d !== null && "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.irc";
    if (!ctx.model.ofKind("determination").some(isIrc)) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-irc-sample", subject: { kind: "model" }, key: "code_of_record.structural.irc",
        title: "Structural Code of Record: IRC 2021 (SAMPLE)", value: "IRC 2021",
        inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "SAMPLE record for the network routes example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no IRC Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
      });
    }
    const l1 = building.level(ctx, { name: "NR Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "NR Level 2", elevation: ft(9) });
    const supports = [0, 12].map((y) => building.wall(ctx, { level: l1, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) }));
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
    const floor = structural.frameFloor(ctx, { floor: deck, supports, joistSize: "2x10", spacing: inch(16), direction: 90 });

    // The joists run from 98 to 107.25 in above Level 1. Both services cut their bottom edge.
    const water = { id: ctx.id("system-water"), kind: "domestic_cold_water", name: "NR-DCW" } as const;
    const [low, high] = [inch(40), inch(98.5)];
    const main = routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: water, height: low, points: [{ ...at(2, 6), height: low }, { ...at(2, 6), height: high }, { ...at(12, 6), height: high }, { ...at(12, 6), height: low }] }).segment(2);
    routes.branch(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: water, trunk: main, points: [at(7, 6), at(7, 9)] });
    const waste = { id: ctx.id("system-waste"), kind: "sanitary", name: "NR-SAN" } as const;
    const drain = routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(2), "pvc"), system: waste, height: inch(99.5), slope: { rise: inch(0.25), per: ft(1) }, points: [at(3, 3), at(13, 3)] }).segment(1);

    const clearance = inch(0.5);
    const found = structural.suggestNetworkRoutes(ctx, { of: ["NR-DCW", drain], clearance });
    ctx.report("4. What is there", { networks: found.networks, meets: [...new Set(found.conflicts.map((c) => c.text))], allowed: found.allowed });
    ctx.report("4. Ways to move both", {
      status: found.status, message: found.message,
      ways: found.suggestions.map((s) => ({ rank: s.rank, steps: s.changes, because: s.because, leastSlopeInPerFt: s.leastSlopeInPerFt, notes: s.notes })),
      limits: found.limits,
    });
    const chosen = found.suggestions.find((s) => s.rank === values.use_route);
    if (chosen) ctx.report("5. Used", structural.useNetworkRoute(ctx, found, chosen).notes);

    if (ctx.model.linkedModels().length) {
      const linked = structural.linkedServiceContacts(ctx, { hosts: [floor], clearance });
      ctx.report("6. Linked services", { links: linked.links, contacts: linked.contacts.map((c) => `${c.class}: ${c.name} (${c.globalId}). ${c.why}`) });
    }
    ctx.label("Whole services past wood framing, two trades in one change. SAMPLE layout, not for construction.");
  },
});
