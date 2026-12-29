// SPDX-License-Identifier: Apache-2.0
import { drawingCaps, type Command, type ModelState } from "@permitzip/bim-kernel";
import { zoningLimits, zoningLimitText, type ZoningLimit } from "@permitzip/bim-pack-civil";
import { SITE_SUMMARY_PARCEL } from "./showcase-site-summary";

export const ZONING_LIMIT_NOTE = "note-c100-zoning-limits";

const WORDS = { option: "GIVEN FOR THIS RUN", parcel: "SET ON THE PARCEL", built_in: "NOT SET, BUILT-IN VALUE" } as const;

const sources = (limits: readonly ZoningLimit[]) => limits.map((l) => ({ runs: [{ text: `${drawingCaps(zoningLimitText(l))}: ${WORDS[l.source]}.` }] }));

/** C-100: where each zoning limit in the summary comes from, and what the same parcel reads with none set. */
export function zoningLimitNote(model: ModelState): Command {
  // The comparison needs only the five control values, never a second copy of the model.
  const element = model.elements[SITE_SUMMARY_PARCEL];
  const parcel = element?.kind === "zone" ? element : undefined;
  return {
    type: "create_text_note", itemId: ZONING_LIMIT_NOTE, ownerId: "sheet-c100", at: { x: 573, y: 470 }, width: 160, textSize: 2.5,
    paragraphs: [
      { runs: [{ text: "WHERE THE ZONING LIMITS COME FROM", bold: true }] },
      ...sources(zoningLimits({}, parcel?.values)),
      ...(parcel ? [{ runs: [{ text: "THE SAME PARCEL WITH NO LIMITS SET", bold: true }] }, ...sources(zoningLimits())] : []),
      { runs: [{ text: "A LIMIT THAT IS NOT SET NEVER PRINTS PASS OR FAIL ABOVE. SET THE ORDINANCE'S FIGURES WITH civil.setZoningRequirements." }] },
    ],
  };
}
