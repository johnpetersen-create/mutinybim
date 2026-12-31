/** Which findings a coordination check lists. Apart from the rules, so help text can name them without loading the checks. */
export const RULESETS = ["default", "coordination", "documents", "issue", "constructability"] as const;
export type Ruleset = (typeof RULESETS)[number];

/**
 * The kinds of detail that often turn into an RFI, as the `constructability`
 * rule set groups its findings. A rule joins that set by naming one of these
 * (`RuleDef.constructability`); the names are stable, so a sheet or a script
 * can sort by them.
 */
export const CONSTRUCTABILITY_CATEGORIES = [
  "gap at structure",
  "through the shell",
  "opening conflict",
  "no service clearance",
  "blocked door",
  "unsupported",
  "open end",
  "fall hazard",
] as const;
export type ConstructabilityCategory = (typeof CONSTRUCTABILITY_CATEGORIES)[number];

/** What each category means, in plain words. */
export const CONSTRUCTABILITY_CATEGORY_WORDS: Readonly<Record<ConstructabilityCategory, string>> = {
  "gap at structure": "A wall that stops short of, or runs past, the slab, roof or bound height it should meet.",
  "through the shell": "A ceiling that comes out through, or lies above, the roof over it.",
  "opening conflict": "A slab opening outside its slab, duplicated, overlapping another, crossing itself, or lacking structural edge framing.",
  "no service clearance": "Something inside a part's clearance zone or an electrical room's dedicated space.",
  "blocked door": "A beam, pipe, duct, part or component in a door's swing or landing.",
  "unsupported": "Equipment with nothing under it, a ceiling or suspended device with no host or structure above within reach, or a long horizontal run with no declared support.",
  "open end": "A duct or pipe end left open with no terminal.",
  "fall hazard": "An unguarded slab or roof edge, low parapet or open floor or roof opening above the supplied drop.",
};
