// SPDX-License-Identifier: Apache-2.0
/**
 * Services through wood framing: what each contact is, the maker's hole rule
 * for engineered joists, and another way for a pipe that cuts them.
 *
 * 1. The IRC Code of Record. A model with none gets a SAMPLE IRC 2021 record.
 * 2. Two floors on walls: 2x10 joists, and SAMPLE I-joists.
 * 3. Three pipes: one through the middle of the 2x10s, one that cuts their
 *    bottom edge, and one through the I-joists' webs.
 * 4. Sort every contact (structural.serviceContacts). The I-joists give
 *    "insufficient": no hole rule is stated, and the missing document is named.
 * 5. State the maker's hole row (structural.holeRules) and read again.
 * 6. Ask for ways round for the pipe that cuts (structural.suggestServiceRoutes).
 *    That changes nothing. A person picks one.
 * 7. Set `use_route` to a rank to put that route in the preview, checked again.
 *
 * Run it: `npm run example -- wood-service-coordination`.
 */
import { building, defineScript, routes, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const [X0, Y0] = [1500, -480];
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const JOIST = "SAMPLE 9-1/2 I-JOIST";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { use_route: { type: "number", label: "Route to use, by rank (0: none)", default: 0, min: 0, max: 5 } },
  notes: { publicNote: "Frame two small wood floors, run three pipes through them, say what each contact is, and suggest another way for the one that cuts the joists, on SAMPLE values." },
  run(ctx, values) {
    const isIrc = (d: unknown) => typeof d === "object" && d !== null && "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.irc";
    if (!ctx.model.ofKind("determination").some(isIrc)) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-irc-sample", subject: { kind: "model" }, key: "code_of_record.structural.irc",
        title: "Structural Code of Record: IRC 2021 (SAMPLE)", value: "IRC 2021",
        inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "SAMPLE record for the service coordination example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no IRC Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
      });
    }
    const l1 = building.level(ctx, { name: "SC Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "SC Level 2", elevation: ft(9) });
    const deck = (y: number) => ({
      supports: [y, y + 12].map((v) => building.wall(ctx, { level: l1, from: at(0, v), to: at(16, v), thickness: inch(5.5), height: inch(98) })),
      floor: building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, y), at(16, y), at(16, y + 12), at(0, y + 12)] }),
    });
    const sawn = structural.frameFloor(ctx, { ...deck(0), joistSize: "2x10", spacing: inch(16), direction: 90 });
    const engineered = structural.frameFloor(ctx, { ...deck(20), joistProduct: { kind: "i_joist", label: JOIST, manufacturer: "Example Wood Co.", series: "SAMPLE", width: inch(2.5), depth: inch(9.5) }, spacing: inch(16), direction: 90 });

    // The 2x10s run from 98 to 107.25 in above Level 1; their middle is 102.6 in up.
    const pipe = (name: string, y: number, up: number) => {
      const height = inch(up);
      return routes.along(ctx, { level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: ctx.id(`system-${name}`), kind: "domestic_cold_water", name }, height, points: [{ ...at(2, y), height }, { ...at(9, y), height }] }).segment(1);
    };
    pipe("DCW-1", 3, 102.6);
    const low = pipe("DCW-2", 6, 98.5);
    pipe("DCW-3", 26, 102.75);

    const clearance = inch(0.5);
    const show = (host: string) => structural.serviceContacts(ctx, { hosts: [host], clearance }).contacts.map((c) => `${c.class}: ${c.role} ${c.size}. ${c.why}${c.missing ? ` Missing: ${c.missing}.` : ""}`);
    ctx.report("4. 2x10 joists", [...new Set(show(sawn))]);
    ctx.report("4. I-joists, no hole rule stated", [...new Set(show(engineered))]);
    structural.holeRules(ctx, engineered, [{ members: [JOIST], shape: "round", max: inch(6), fromSupport: inch(12), spacing: inch(8), flange: inch(1.5), source: "SAMPLE hole chart; copy your maker's", revision: "A" }]);
    ctx.report("5. I-joists, with the maker's row", [...new Set(show(engineered))]);

    const found = structural.suggestServiceRoutes(ctx, { run: low, clearance });
    ctx.report("6. Another way for DCW-2", {
      status: found.status, message: found.message,
      routes: found.suggestions.map((s) => ({ rank: s.rank, through: s.through, bends: s.bends, holes: s.holes, length: s.length })),
      notChecked: found.notChecked,
    });
    const chosen = found.suggestions.find((s) => s.rank === values.use_route);
    if (chosen) ctx.report("7. Used", structural.useServiceRoute(ctx, found, chosen));
    ctx.label("Services through wood framing, sorted, with another way for one. SAMPLE layout, not for construction.");
  },
});
