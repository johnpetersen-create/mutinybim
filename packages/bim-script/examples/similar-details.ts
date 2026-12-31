// SPDX-License-Identifier: Apache-2.0
/**
 * Details like this one: the model's other drafting detail views (or drafting
 * detail groups) ranked by how like one detail they are, on properties and
 * weights the script states (#2265). On Showcase the query is the RTU-1 roof
 * curb detail (`view-detail-rtu-curb`); on another model it picks the first
 * drafting detail view.
 *
 * Each match lists, property by property, its value beside the query's and
 * how close it is (1 the same, 0 nothing alike) along with an explanation of
 * which components, categories, shapes, keynotes, tags or linked element/part
 * types matched. A property either detail can't give stays `not_compared` with
 * its side and reason and counts as no match, so sparse details never inflate.
 * `weighted` is the order, the weighted mean of the closeness figures. Pass
 * `scope: "groups"` or `scope: "all"` to compare drafting detail groups
 * (`detailGroup`) too. The read saves nothing.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- similar-details --showcase`.
 */
import { building, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const draftingDetails = ctx.model
      .ofKind("view")
      .filter((v) => !v.deleted && v.viewType === "detail" && !(v.props as { readonly diagram?: unknown } | undefined)?.diagram);
    const target =
      draftingDetails.find((v) => v.id === "view-detail-rtu-curb") ??
      draftingDetails[0];
    if (!target) {
      ctx.report("Details like it", "This model has no drafting detail views to compare.");
      return;
    }

    const like = building.similarDetails(ctx, {
      to: target.id,
      by: { components: 1, categories: 0.75, shapes: 0.5, discipline: 0.5, scale: 0.5, linkedTypes: 0.5, keynotes: 0.25 },
      limit: 5,
    });
    ctx.report("Query", {
      detail: like.query.name,
      id: like.query.detailId,
      refCode: like.query.refCode,
      discipline: like.query.discipline,
      scale: like.query.scale,
      itemCount: like.query.itemCount,
      components: like.query.components,
    });
    ctx.report(
      "Details like it",
      like.results.map((m) => ({
        detail: m.name,
        id: m.detailId,
        refCode: m.refCode,
        weighted: m.weighted,
        properties: Object.fromEntries(
          m.properties.map((p) => [
            p.name,
            p.status === "compared" ? { close: p.close, why: p.explanation } : `not_compared (${p.missing?.side}): ${p.missing?.reason}`,
          ]),
        ),
        hasThatQueryHasnt: m.extra,
      })),
    );
    ctx.report("Compared", { details: like.compared, scope: like.scope, leftOut: like.excluded });
  },
});
