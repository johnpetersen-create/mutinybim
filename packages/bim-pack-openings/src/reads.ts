/**
 * Batch 20 (#447): the add-on's script entry points as add-on reads (`PACK_READ_POINT`). A sealed script calls them
 * with `ctx.read("openings.check_door", { elementId })` on a model that pins the add-on; the host runs the read on the
 * script's working model (its slice and its own edits so far), inside the model's pack set. Each read is a thin
 * wrapper over `openings` (script-api.ts), so it returns the same detached values. Inputs are checked here, and a bad
 * one gets a refusal (`{ refused }`) in words, which fails the run with them.
 *
 * A read sees only what the script's reads bring. An element outside them is absent from the model the read gets,
 * which a read can't tell apart from an element that doesn't exist, so a refusal for an absent element names both.
 */
import { elementsOfKind } from "@permitzip/bim-kernel";
import type { ModelState, PackReadDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { doorOf } from "./door-facts";
import { openings } from "./script-api";

/** The read ids, in the order the README lists them. */
export const OPENINGS_READ_IDS = ["openings.check", "openings.check_door", "openings.door_rating_handover", "openings.closure_label", "openings.read_part", "openings.records", "openings.access_gaps", "openings.rule_tiers", "openings.sort_findings", "openings.showcase_commands"] as const;
export type OpeningsReadId = (typeof OPENINGS_READ_IDS)[number];

const refuse = (refused: string): PackRefusal => ({ refused });

/** The input parsed by `schema`, or a refusal naming each problem. */
function parsed<T>(schema: z.ZodType<T>, input: unknown, what: string): T | PackRefusal {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const problems = r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message));
  return refuse(`${what} input: ${problems.join("; ")}.`);
}
const isRefusal = (v: unknown): v is PackRefusal => typeof v === "object" && v !== null && "refused" in v;

const text = z.string();
const id = z.string().trim().min(1, "a non-blank id");
const REQUIREMENT = z.union([z.string(), z.boolean()]).optional();

const RULE_TIERS_INPUT = z.strictObject({ rules: z.array(id).max(500).optional() });
// A finding as checks.clashes gives it: other fields ride along unchanged.
const SORT_INPUT = z.strictObject({
  findings: z.array(z.looseObject({ id, rule: id, severity: z.enum(["error", "warning", "info"]) })).max(5000),
});

const CHECK_INPUT = z.strictObject({
  doorType: text.optional(),
  frameType: text.optional(),
  hardwareSet: text.optional(),
  securityType: text.optional(),
  weatheringSet: text.optional(),
  finishSet: text.optional(),
  fireRating: text.optional(),
  fire: REQUIREMENT,
  egress: REQUIREMENT,
  accessible: REQUIREMENT,
  electrified: REQUIREMENT,
  securityDevices: REQUIREMENT,
  weathering: REQUIREMENT,
});
const CHECK_DOOR_INPUT = z.strictObject({ elementId: id });
const RATING_HANDOVER_INPUT = z.strictObject({
  doors: z.array(z.strictObject({ elementId: id.max(128), readBy: z.enum(["geometric", "visual", "held"]).optional() })).min(1).max(200),
});
const READ_PART_INPUT = z.strictObject({ text });
const RECORDS_INPUT = z.strictObject({ code: text });
const ACCESS_INPUT = z.strictObject({
  levels: z.array(z.strictObject({ name: z.string().trim().min(1, "a non-blank name"), doors: z.array(id) })),
});
const SHOWCASE_INPUT = z.strictObject({
  levelId: id,
  idPrefix: z.string().trim().min(1).optional(),
  origin: z.strictObject({ x: z.number().finite(), y: z.number().finite() }).optional(),
  tables: z.enum(["if_missing", "never", "add"]).optional(),
});

/** What the host says the model handed to a read holds (`PackReadScope`, #771); absent on older hosts. */
interface ReadScope {
  holdsAll?(kind: string): boolean;
}

/** Why an element that should be in the model isn't: outside the script's reads, or not there at all. */
const absent = (noun: string, elementId: string, reads: string) =>
  `${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${elementId} isn't in what this script reads (${reads}), or there's no ${noun} ${elementId} in the model.`;

const hasCatalog = (model: ModelState) => elementsOfKind(model.elements, "service_catalog").length > 0;
const hasOpening = (model: ModelState) => elementsOfKind(model.elements, "opening").length > 0;

export const OPENINGS_READS: readonly PackReadDef[] = [
  {
    id: "openings.check",
    label: "Openings: check an opening typed as library codes and requirements",
    run(_model, input) {
      const p = parsed(CHECK_INPUT, input, "openings.check");
      return isRefusal(p) ? p : openings.check(p);
    },
  },
  {
    id: "openings.check_door",
    label: "Openings: check a door from its library fields",
    run(model, input) {
      const p = parsed(CHECK_DOOR_INPUT, input, "openings.check_door");
      if (isRefusal(p)) return p;
      const el = model.elements[p.elementId];
      if (!el) return refuse(absent("element", p.elementId, 'add "opening" to reads.kinds, or the id to reads.ids'));
      if (!doorOf(el)) return { elementId: p.elementId, check: null, why: `${p.elementId} isn't a door` };
      const check = openings.checkDoor(model, p.elementId);
      return check ? { elementId: p.elementId, check } : { elementId: p.elementId, check: null, why: `${p.elementId} fills no opening-library field` };
    },
  },
  {
    id: "openings.door_rating_handover",
    label: "Openings: handover rating annotations for selected doors, with explicit not-rated and unannotated values kept separate",
    run(model, input) {
      const p = parsed(RATING_HANDOVER_INPUT, input, "openings.door_rating_handover");
      if (isRefusal(p)) return p;
      return openings.doorRatingHandover(model, p.doors.map((door) => ({ elementId: door.elementId, ...(door.readBy ? { readBy: door.readBy } : {}) })));
    },
  },
  {
    id: "openings.read_part",
    label: "Openings: read a part number or model string segment by segment",
    run(_model, input) {
      const p = parsed(READ_PART_INPUT, input, "openings.read_part");
      return isRefusal(p) ? p : openings.readPart(p.text);
    },
  },
  {
    id: "openings.records",
    label: "Openings: the library records with a code",
    run(_model, input) {
      const p = parsed(RECORDS_INPUT, input, "openings.records");
      return isRefusal(p) ? p : openings.records(p.code);
    },
  },
  {
    id: "openings.access_gaps",
    label: "Openings: the card-reader doors that none of the access levels given names",
    run(model, input, scope?: ReadScope) {
      const p = parsed(ACCESS_INPUT, input, "openings.access_gaps");
      if (isRefusal(p)) return p;
      // A reader door outside the script's reads would be missed, and an unnamed door is exactly what this read finds,
      // so it needs every door. A host that says what the model holds (#771) is trusted; an older one is refused only
      // when the read sees no opening at all.
      if (scope?.holdsAll && !scope.holdsAll("opening"))
        return refuse('This script\'s reads don\'t hold every door, so the read can\'t tell which card-reader doors no access level names. Add "opening" to reads.kinds.');
      if (!scope?.holdsAll && !hasOpening(model))
        return refuse('The read can\'t see any door, so it can\'t tell which card-reader doors no access level names. Add "opening" to reads.kinds; if the model has no doors, there is nothing to check.');
      return openings.accessGaps(model, p.levels);
    },
  },
  {
    id: "openings.rule_tiers",
    label: "Openings: each rule's tier (life safety first), its \"not checked\" list and citation slot",
    run(_model, input) {
      const p = parsed(RULE_TIERS_INPUT, input, "openings.rule_tiers");
      return isRefusal(p) ? p : openings.ruleTiers(p.rules);
    },
  },
  {
    id: "openings.sort_findings",
    label: "Openings: findings in the add-on's safety-first order, each with its tier",
    run(_model, input) {
      const p = parsed(SORT_INPUT, input, "openings.sort_findings");
      return isRefusal(p) ? p : { findings: openings.sortFindings(p.findings) };
    },
  },
  {
    id: "openings.showcase_commands",
    label: "Openings: the commands that add the Showcase sheet on a level",
    run(model, input, scope?: ReadScope) {
      const p = parsed(SHOWCASE_INPUT, input, "openings.showcase_commands");
      if (isRefusal(p)) return p;
      const lvl = model.elements[p.levelId];
      if (!lvl) return refuse(absent("level", p.levelId, "set reads.levels"));
      if (lvl.kind !== "level") return refuse(`${p.levelId} is a ${lvl.kind}, not a level.`);
      const opts = { levelId: p.levelId, ...(p.idPrefix ? { idPrefix: p.idPrefix } : {}), ...(p.origin ? { origin: p.origin } : {}) };
      const mode = p.tables ?? "if_missing";
      if (mode === "never") return { commands: openings.showcaseCommands({ ...opts, tables: "never" }) };
      // "add": the caller says the model has no rating or exit table; the example ones go in.
      if (mode === "add") return { commands: openings.showcaseCommands({ ...opts, elements: {} }) };
      // Batch 18's once-per-model rule reads the model's records, so it needs all of them. A host that says what the
      // model holds (#771) is trusted: a script whose reads leave some catalog records out (one pulled in by id) is
      // refused, since replaying its tables could add a second pair or overwrite saved ones. With no scope (an older
      // host), the read can still tell when it sees no records at all.
      if (scope?.holdsAll && !scope.holdsAll("service_catalog"))
        return refuse(
          'This script\'s reads don\'t hold every catalog record, so the read can\'t tell whether the model already has rating or exit tables. Add "service_catalog" to reads.kinds; if the model really has none, pass tables: "add" (or "never" to add no table).',
        );
      if (!scope?.holdsAll && !hasCatalog(model))
        return refuse(
          'The read can\'t see the model\'s catalog records, so it can\'t tell whether the model already has rating or exit tables. Add "service_catalog" to reads.kinds; if the model really has none, pass tables: "add" (or "never" to add no table).',
        );
      return { commands: openings.showcaseCommands({ ...opts, elements: model.elements }) };
    },
  },
  {
    // 0.10.0 (#358): the closure's rating label and schedule cells, the same for a hinged or a rolling door.
    id: "openings.closure_label",
    label: "Openings: door operation, rating label and schedule cells for a hinged, sliding or rolling door",
    run(model, input) {
      const p = parsed(CHECK_DOOR_INPUT, input, "openings.closure_label");
      if (isRefusal(p)) return p;
      const el = model.elements[p.elementId];
      if (!el) return refuse(absent("element", p.elementId, 'add "opening" to reads.kinds, or the id to reads.ids'));
      const label = openings.closureLabel(model, p.elementId);
      return label ?? { elementId: p.elementId, label: null, why: `${p.elementId} isn't a door` };
    },
  },
];
