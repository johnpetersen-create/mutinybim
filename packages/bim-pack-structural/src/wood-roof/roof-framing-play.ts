// SPDX-License-Identifier: Apache-2.0
import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { sawnStock } from "../wood-floor/floor-framing-settings";
import { framedSurfaceOf } from "./framed-surface";
import { isRoofFraming, readRoofSettings, ROOF_FRAMING_CLASS, ROOF_KEYS, roofSettingValues } from "./roof-framing-settings";

/** Stands for stored text a guest doesn't get: read back, it frames what the original did. */
const WITHHELD = "?";

/**
 * What a guest needs to draw a roof's rafters, written again from the checked
 * settings. Stored text never goes: not a saved record, a size this framing
 * can't read, or an id that is not a drawn support or surface. Trusses are parts of their own.
 */
export const ROOF_FRAMING_PLAY_VALUES: PlayValuesRow = {
  id: "structural.roof_framing",
  keys: [],
  forClass: {
    classId: ROOF_FRAMING_CLASS,
    keys: Object.values(ROOF_KEYS),
    read(el, elements): Record<string, string | number> {
      if (!isRoofFraming(el)) return {};
      const { roofId, settings: s, problems, saved } = readRoofSettings(el);
      const roof = roofId ? elements[roofId] : undefined;
      if (!roofId || !framedSurfaceOf(roof)) return {};
      // The roof alone frames nothing, and still says a second set on this roof is a duplicate.
      const named = { [ROOF_KEYS.roof]: roofId };
      if (saved) return { ...named, [ROOF_KEYS.saved]: "saved" };
      if (problems.length || s.system === "trusses" || !s.rafter || s.spacingMm === null) return named;
      const postSize = (post: string | null) => post && (/^\s*\d{1,2}\s*[x×]\s*\d{1,2}\s*$/i.test(post) ? post.trim() : WITHHELD);
      const out = roofSettingValues({
        roofId, rafterSize: s.rafter.label, spacingMm: s.spacingMm, layoutFrom: s.layoutFrom,
        supports: s.supports.map((id) => (elements[id]?.kind === "wall" || elements[id]?.kind === "beam" ? id : WITHHELD)),
        flatDirectionDeg: s.flatDirectionDeg,
        breaks: s.breaks && { ...s.breaks, size: sawnStock(s.breaks.size)?.label ?? WITHHELD, postSize: postSize(s.breaks.postSize) },
        ridge: s.ridge, ridgeSize: s.ridgeStock?.label ?? null, hipSize: s.hip?.label ?? null,
        ridgePosts: { ...s.ridgePosts, postSize: postSize(s.ridgePosts.postSize) },
        headerPlies: s.headerPlies, trimmerPlies: s.trimmerPlies, openings: s.openings, blockingAtSupports: s.blockingAtSupports, rafters: s.rafters,
        joined: s.joined.map((id) => (framedSurfaceOf(elements[id]) ? id : WITHHELD)), valley: s.valley, valleySize: s.valleyStock?.label ?? null,
        rafterTies: s.rafterTies && { size: s.rafterTies.stock.label, abovePlateMm: s.rafterTies.atMm, every: s.rafterTies.every },
        collarTies: s.collarTies && { size: s.collarTies.stock.label, belowRidgeMm: s.collarTies.atMm, every: s.collarTies.every },
        purlins: s.purlins.map((x) => ({ ...x, facetId: /^(?:r\d+)?f\d+[a-z]?$/.test(x.facetId) ? x.facetId : WITHHELD, posts: { ...x.posts, postSize: postSize(x.posts.postSize) } })),
      });
      if ("refused" in out) return named;
      return Object.fromEntries(Object.entries(out.values).flatMap(([key, value]) => (value === null ? [] : [[key, value] as const])));
    },
  },
};
