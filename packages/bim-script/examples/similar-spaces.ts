// SPDX-License-Identifier: Apache-2.0
/**
 * Rooms like this one: the model's other rooms ranked by how like one room
 * they are, on properties and weights the script states. On Showcase the
 * query is office 219A; sheet G-965 shows the same comparison with every
 * weight 1.
 *
 * Each match lists, property by property, its value beside the query's and
 * how close it is (1 the same, 0 nothing alike). A property either room
 * can't give is named as missing with the reason and counts as no match:
 * only rooms made from their walls give exterior wall length and doors.
 * `weighted` is the order, the weighted mean of the closeness figures;
 * there is no hidden score. Each match also lists the wall types, part types
 * and open questions it has that the query hasn't. The read saves nothing.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- similar-spaces --showcase`.
 */
import { building, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    // Showcase's office 219A; on a model without it, say so and stop.
    if (!ctx.model.ofKind("space").some((s) => s.number === "219A")) {
      ctx.report("Rooms like it", "This model has no room 219A to compare with. Give building.similarSpaces the id or number of one of yours.");
      return;
    }
    // Weights are yours to choose: use and area count most here, the walls and doors less.
    const like = building.similarSpaces(ctx, {
      to: "219A",
      by: { use: 1, area: 1, aspect: 0.5, ceilingHeight: 0.5, exteriorWallLength: 0.5, doors: 0.25 },
      limit: 5,
    });
    ctx.report("Query", { room: `${like.query.number} ${like.query.name}`, ...Object.fromEntries(Object.entries(like.query.traits).map(([k, t]) => [k, t.value ?? `missing: ${t.missing}`])) });
    ctx.report(
      "Rooms like it",
      like.results.map((m) => ({
        room: `${m.number} ${m.name}`,
        weighted: m.weighted,
        close: Object.fromEntries(m.properties.map((p) => [p.name, p.close ?? `missing (${p.missing?.side}): ${p.missing?.reason}`])),
        hasThatQueryHasnt: m.extra,
      })),
    );
    ctx.report("Compared", { rooms: like.compared, leftOut: like.excluded });
  },
});
