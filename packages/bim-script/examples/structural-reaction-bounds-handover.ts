// SPDX-License-Identifier: Apache-2.0
/**
 * Carry outward-rounded structural simple-beam reaction bounds into Moves
 * `checks.loadedHandover` without relaxing strict capacity checks.
 *
 * Synthetic 740 mm simple span with a 3,600 N point load at 185 mm or its
 * mirror 555 mm (exact heavy reaction = 2,700 N in both orientations).
 * At declared capacity 2,700 N, both orientations report `not_proven`
 * (straddling enclosure, zero mirror asymmetry); at 2,699 N both report
 * `short`; at 2,701 N both report `met`. Replays each receipt against its
 * exact request. Synthetic statics and declared holder capacity only; no
 * load factors, real equipment ratings, dynamic support, or approval claims.
 *
 * Run: npm run example -- structural-reaction-bounds-handover --showcase
 */
import { checks, defineScript, structural } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Carry outward-rounded simple-beam reaction bounds into Moves loaded handover." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const cases: {
      readonly atMm: number;
      readonly heavyEnd: "start" | "end";
      readonly boundsN: readonly [number, number];
      readonly scalarN: number;
      readonly widthN: number;
      readonly verdicts: Record<string, { readonly verdict: string; readonly stop: string | null; readonly replayed: boolean }>;
    }[] = [];

    for (const atMm of [185, 555] as const) {
      const bounds = structural.simpleBeamReactionBounds({
        span: { value: 740, unit: "mm" },
        uniform: { value: 0, unit: "N/m" },
        pointLoads: [{ load: { value: 3600, unit: "N" }, at: { value: atMm, unit: "mm" } }],
      });
      const heavyEnd = atMm === 185 ? "start" : "end";
      const heavy = heavyEnd === "start" ? bounds.start : bounds.end;
      const verdicts: Record<string, { readonly verdict: string; readonly stop: string | null; readonly replayed: boolean }> = {};
      for (const capN of [2699, 2700, 2701] as const) {
        const request = {
          domain: [0, 1] as const,
          loadN: heavy.boundsN,
          holders: [{ id: "shoe", engages: [0, 0] as const, releases: [1, 1] as const, capacityN: [capN, capN] as const }],
        };
        const { witness } = await checks.loadedHandover(request);
        const { check } = await checks.loadedHandover(request, { witness });
        if (!check.accepted) throw new Error(`Loaded handover replay rejected: ${check.reason ?? "unknown"}`);
        verdicts[`${capN}N`] = { verdict: check.verdict, stop: check.stop, replayed: check.accepted };
      }
      cases.push({
        atMm,
        heavyEnd,
        boundsN: heavy.boundsN,
        scalarN: heavy.scalarN,
        widthN: heavy.widthN,
        verdicts,
      });
    }

    ctx.report("Mirrored simple-beam reaction bounds to Moves loaded handover", {
      exactHeavyReactionN: 2700,
      mirroredVerdictsMatch: JSON.stringify(cases[0]?.verdicts) === JSON.stringify(cases[1]?.verdicts),
      cases,
      limits: [
        "Synthetic statics and declared holder capacity only.",
        "No load factors, real equipment ratings, dynamic support, or field/design approval claims.",
      ],
    });
  },
});
