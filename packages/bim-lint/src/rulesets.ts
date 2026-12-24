/** Which findings a coordination check lists. Apart from the rules, so help text can name them without loading the checks. */
export const RULESETS = ["default", "coordination", "documents", "issue"] as const;
export type Ruleset = (typeof RULESETS)[number];
