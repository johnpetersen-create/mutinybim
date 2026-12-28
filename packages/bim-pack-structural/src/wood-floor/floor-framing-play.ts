// SPDX-License-Identifier: Apache-2.0
import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { DRAWN_FLANGE, DRAWN_JOIST, DRAWN_WEB, iJoistOutline, readHoleRules } from "../framing-cuts/hole-rules";
import { FLOOR_FRAMING_CLASS, FLOOR_KEYS, floorSettingValues, isFloorFraming, readFloorSettings, sawnStock } from "./floor-framing-settings";

/** Stands for stored text a guest doesn't get: read back, it frames what the original did. */
const WITHHELD = "?";

/**
 * What a guest needs to draw a floor's framing, written again from the checked
 * settings. Stored text never goes: not a maker, product or girder name, a
 * saved record, or an id that isn't a wall or beam here.
 */
export const FLOOR_FRAMING_PLAY_VALUES: PlayValuesRow = {
  id: "structural.floor_framing",
  keys: [],
  forClass: {
    classId: FLOOR_FRAMING_CLASS,
    keys: [...Object.values(FLOOR_KEYS), DRAWN_FLANGE, DRAWN_WEB],
    read(el, elements): Record<string, string | number> {
      if (!isFloorFraming(el)) return {};
      const { floorId, settings: s, problems, saved } = readFloorSettings(el);
      if (!floorId || elements[floorId]?.kind !== "slab") return {};
      // The floor alone frames nothing, and still says a second set on this floor is a duplicate.
      const named = { [FLOOR_KEYS.floor]: floorId };
      if (saved) return { ...named, [FLOOR_KEYS.saved]: "saved" };
      if (problems.length || !s.joist || s.spacingMm === null || s.directionDeg === null) return named;
      const { joist, rim } = s;
      const letter = (i: number) => String.fromCharCode(65 + i);
      // Named as the guest's own copy names them: a wall or beam by its id, a girder by its letter.
      const cantilevers = Object.fromEntries(Object.entries(s.cantilevers ?? {}).flatMap(([id, back]) => {
        const g = s.girders.findIndex((x) => x.id === id);
        return g >= 0 ? [[letter(g), back] as const] : ["wall", "beam"].includes(elements[id]?.kind ?? "") ? [[id, back] as const] : [];
      }));
      const out = floorSettingValues({
        floorId, spacingMm: s.spacingMm, directionDeg: s.directionDeg, layoutFrom: s.layoutFrom,
        ...(joist.kind === "sawn" || joist.kind === "cfs" ? { joistSize: joist.label } : { joistProduct: { kind: joist.kind, label: DRAWN_JOIST, manufacturer: WITHHELD, widthMm: joist.widthMm, depthMm: joist.depthMm } }),
        curvedRim: s.curvedRim,
        rimSize: rim && rim !== joist ? rim.label : null,
        supports: s.supports.map((id) => (["wall", "beam"].includes(elements[id]?.kind ?? "") ? id : WITHHELD)),
        // At most 24 fit in the two fields, so a letter names each.
        girders: s.girders.map((g, i) => ({ ...g, id: letter(i), size: sawnStock(g.size)?.label ?? WITHHELD, postSize: g.postSize && (sawnStock(g.postSize)?.label ?? WITHHELD) })),
        headerPlies: s.headerPlies, trimmerPlies: s.trimmerPlies, openings: s.openings,
        blockingAtSupports: s.blockingAtSupports, blockingRows: s.blockingRows, bridgingRows: s.bridgingRows, joists: s.joists, cantilevers,
      });
      if ("refused" in out) return named;
      const values = Object.fromEntries(Object.entries(out.values).flatMap(([key, value]) => (value === null ? [] : [[key, value] as const])));
      const cut = joist.kind === "i_joist" ? iJoistOutline(joist.label, readHoleRules(el).rules) : null;
      return cut ? { ...values, [DRAWN_FLANGE]: cut.flangeMm, [DRAWN_WEB]: cut.webMm } : values;
    },
  },
};
