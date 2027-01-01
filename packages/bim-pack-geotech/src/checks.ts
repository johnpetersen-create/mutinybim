import { qty, to } from "@permitzip/bim-units";
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { boringRecords, decodeBoring } from "./elements";
import { GEOTECH_KIND, GEOTECH_LINT, GEOTECH_PACK_ID } from "./ids";
import { nameKey } from "./log";
import { placeCollar } from "./overlay";

const ft = (mm: number): number => to(qty("length", mm, "mm"), "ft");

export const GEOTECH_LINT_RULES: readonly RuleDef[] = [
  {
    id: GEOTECH_LINT.boringNotPlaced,
    version: 1,
    pack: GEOTECH_PACK_ID,
    severity: "warning",
    title: "A boring's elevations can't be compared with the site's",
    scope: "element",
    kinds: [GEOTECH_KIND.boring],
    reads: ["site"],
    run(ctx, el) {
      const read = decodeBoring(el);
      if (!read.ok) return;
      const { boring: log, position } = read.boring;
      const place = placeCollar(ctx.model.elements, log.collar);
      if (place.status === "placed") return;
      ctx.emit({
        rule: GEOTECH_LINT.boringNotPlaced,
        severity: "warning",
        elementIds: [el.id],
        at: { level: ctx.levelNameOf(el), x_ft: ft(position.x), y_ft: ft(position.y), z_ft: 0 },
        message: `Boring ${log.name} isn't drawn on sections. ${place.reason}`,
      });
    },
  },
  {
    // The commands refuse a shared name, but undoing a rename can bring one back.
    id: GEOTECH_LINT.boringNameShared,
    version: 1,
    pack: GEOTECH_PACK_ID,
    severity: "error",
    title: "Two borings have one name",
    scope: "element",
    kinds: [GEOTECH_KIND.boring],
    reads: [GEOTECH_KIND.boring],
    run(ctx, el) {
      const read = decodeBoring(el);
      if (!read.ok) return;
      const { boring: log, position } = read.boring;
      const others = boringRecords(ctx.model.elements).filter((o) => {
        const other = o.id > el.id ? decodeBoring(o) : null;
        return other?.ok && nameKey(other.boring.boring.name) === nameKey(log.name);
      });
      if (others.length === 0) return;
      ctx.emit({
        rule: GEOTECH_LINT.boringNameShared,
        severity: "error",
        elementIds: [el.id, ...others.map((o) => o.id)],
        at: { level: ctx.levelNameOf(el), x_ft: ft(position.x), y_ft: ft(position.y), z_ft: 0 },
        message: `${others.length + 1} borings are named ${log.name}, so a contact or a water reading can be taken for the wrong hole's. Rename all but one.`,
      });
    },
  },
];
