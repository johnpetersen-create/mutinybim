import { z } from "zod";
import { CONTENT_DIGEST_RE, MAX_METRICS, MAX_METRICS_SERIES_MILESTONES, isRegistryIdShape, readAuthorRef, type AuthorRef } from "@permitzip/bim-kernel";
import { KIND_IDS, UNIT_CODES, unitAllowed } from "@permitzip/bim-units";
import { itemBase, semver, spdxExpression, text } from "../item-base";

/**
 * The `script` library item (round 11 X11; SCRIPTING-PROPOSAL §5.4): a
 * script's source and its manifest (kind, typed parameters, presets, what it
 * reads), its licence and authors, semver version and the version it came
 * from. Approval for agent use is the host's (per firm, per version and
 * hash), never stored in the item, so approving changes no content hash.
 *
 * Stored value lists stay open where a newer kit may add values (script
 * kinds, languages): a reader keeps one it doesn't know; the kit refuses to
 * run it.
 */

export const SCRIPT_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,119}$/;
export const SCRIPT_PARAMETER_NAME_PATTERN = /^[a-z][a-zA-Z0-9_]{0,47}$/;
/** Largest script source a library item holds (a script is a recipe, not a bundle of data). */
export const MAX_SCRIPT_SOURCE_CHARS = 200_000;

/** `part` makes part types; `layout` and `route` make edits. Open: a newer kit's kind is kept. */
export const SCRIPT_KINDS = ["part", "layout", "route"] as const;
export type ScriptKind = (typeof SCRIPT_KINDS)[number] | (string & {});

const registryId = z.string().refine(isRegistryIdShape, "a registry id such as wall or mep.air_terminal");
const label = text(120);

/** One parameter value as stored: quantities in coherent SI (bim-units), so a value means the same in every unit system. */
export const scriptValueSchema = z.union([z.string().max(400), z.number().finite(), z.boolean()]);
export type ScriptValue = z.infer<typeof scriptValueSchema>;

const quantityParameter = z.object({
  type: z.literal("quantity"),
  kind: z.enum(KIND_IDS),
  /** The unit a form shows it in; values are stored in SI. */
  unit: z.enum(UNIT_CODES),
  label,
  description: z.string().max(400).optional(),
  default: z.number().finite().optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
}).refine(({ kind, unit }) => unitAllowed(kind, unit), {
  path: ["unit"],
  error: "Choose a display unit that matches the quantity kind",
});

export const scriptParameterSchema = z.discriminatedUnion("type", [
  quantityParameter,
  z.object({ type: z.literal("number"), label, description: z.string().max(400).optional(), integer: z.boolean().optional(), default: z.number().finite().optional(), min: z.number().finite().optional(), max: z.number().finite().optional() }),
  z.object({ type: z.literal("choice"), label, description: z.string().max(400).optional(), choices: z.array(z.object({ value: text(80), label: text(120) })).min(1).max(100), default: text(80).optional() }),
  z.object({ type: z.literal("boolean"), label, description: z.string().max(400).optional(), default: z.boolean().optional() }),
  z.object({ type: z.literal("text"), label, description: z.string().max(400).optional(), maxLength: z.number().int().min(1).max(400).optional(), default: z.string().max(400).optional() }),
  /** A part type the model (or the slice) has, by type id; `category` narrows the choice. */
  z.object({ type: z.literal("part_type"), label, description: z.string().max(400).optional(), category: registryId.optional() }),
]);
export type ScriptParameter = z.infer<typeof scriptParameterSchema>;

const variantId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const variantPin = z.object({ lineageId: variantId, versionId: variantId, revision: z.number().int().nonnegative().safe() }).strict();
const orderedVariants = z.object({
  base: variantPin,
  order: z.array(z.object({ id: variantId, saved: variantPin }).strict()).min(1).max(12),
  selected: z.array(variantId).max(12),
}).strict();
const compareToBase = z.object({
  base: variantPin,
  options: z.array(z.object({ id: variantId, saved: variantPin }).strict()).min(1).max(6),
  elementIds: z.array(text(200)).min(1).max(500),
  interfaces: z.array(z.object({ id: variantId, label: text(120), elementIds: z.array(text(200)).min(1).max(500) }).strict()).max(12).optional(),
  /** Also read sanitized full-model snapshots for comparable options so `branches.compareToBaseMetrics` can evaluate energy, quantities, cost and embodied carbon (#2353 / #2262). */
  metrics: z.boolean().optional(),
}).strict();
const savedVersionGuard = z.object({
  /** Target saved version on this option branch: version id, exact unique name, or revision number. */
  version: z.union([text(200), z.number().int().min(0).safe()]),
  /** Optional earlier saved version on this branch to bound the intervening-editor check; defaults to the immediately preceding saved version or branch base. */
  previousVersion: z.union([text(200), z.number().int().min(0).safe()]).optional(),
}).strict();

/**
 * What a script reads of the model. Hosts serialise only this slice; a read
 * beyond it is a plain error naming what to add (bim-script `ScriptReadError`).
 */
export const scriptReadsSchema = z
  .object({
    /** Every element and connection of the model (for whole-model reviews such as `wallGapRepairPreview`, `compareWallAlternatives`, and `groupAssignmentReview`). */
    all: z.boolean().optional(),
    /** Levels and the model's settings. */
    levels: z.boolean().optional(),
    /** Every element of these kinds. */
    kinds: z.array(registryId).max(50).optional(),
    /** These element ids, or the person's selection when the run starts. */
    ids: z.union([z.literal("selection"), z.array(text(200)).max(5000)]).optional(),
    /**
     * Part types whose type id matches one of these (`*` matches any run of
     * characters): a built-in id with its version (`builtin:panelboard-225@1`),
     * a firm's or pack's dotted id (`acme.rtu.10t`), or a pattern (`acme.rtu.*`).
     */
    partTypes: z.array(z.string().regex(/^[A-Za-z0-9._:@*-]{1,200}$/, "isn't a part type id or pattern (letters, digits and . _ : @ -, with * for any run of characters, such as builtin:panelboard-225@1 or acme.rtu.*)")).max(50).optional(),
    /** Field paths `ctx.model.field(id, path)` reads, worked out by the kernel on the working copy (round 15). */
    fields: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,199}$/, "a field path such as fire_rating or values.flow")).max(200).optional(),
    /** Schedule views whose rows `ctx.model.rows(viewId)` reads (round 15). */
    rows: z.array(text(200)).max(100).optional(),
    /** Calculations `ctx.calc(id, inputs)` runs, by calc id (round 15). */
    calc: z.array(z.string().regex(/^[a-z][a-z0-9._-]{0,119}$/, "a calc id such as pressure_loss")).max(50).optional(),
    /** `ctx.model.footprint(levelId)`: each level's outline from its walls and slabs (round 15). */
    footprint: z.boolean().optional(),
    /** Linked IFC/architectural reference geometry (`ctx.model.linkedWalls`, `linkedOpenings`, `linkedSpaces`, `linkedElements`, `snapToLinkedWall`). */
    linked: z.boolean().optional(),
    /**
     * Pins a working copy's read of Main's linked models to this complete revision set, for a report or an edit.
     * Optional: `linked` alone reads them as registered, and the preview names the revisions it read.
     * A revision is the host's: a tagged content digest, or the 64 hex digits hosted models have used.
     */
    linkedRevisions: z.array(z.string().refine((v) => /^[a-f0-9]{64}$/.test(v) || CONTENT_DIGEST_RE.test(v), "isn't a linked model revision (copy it from ctx.model.linkedModels() or a preview's linked_revisions)")).min(1).max(8).optional(),
    /** Read current parent-relative distances for up to 16 visible branches, or specific branch ids. */
    branchStatus: z.union([z.literal(true), z.array(text(64)).min(1).max(16)]).optional(),
    /** Hosted model pull requests. true lists visible summaries. A UUID requests one full discussion. */
    pullRequests: z.union([z.literal(true), z.string().uuid()]).optional(),
    /**
     * Questions and replies on the model's other branches (`branches.questions`): true for Main and the
     * newest open branches, or the branches to read by id or name ("main" for Main).
     */
    branchQuestions: z.union([z.literal(true), z.array(text(80)).min(1).max(20)]).optional(),
    /**
     * Cross-branch coordination state (`branches.coordination`, #2793): active work assignments,
     * recorded dependencies/assumptions, unread change notices, and question resolution proposals/decisions.
     */
    coordination: z.boolean().optional(),
    /** Only saved pins. The authenticated host supplies the model family. */
    orderedVariants: orderedVariants.optional(),
    /**
     * Options against the saved base they were branched from (`branches.compareToBase`, #2353): saved pins
     * on Main or a branch, the element ids to review and optional named interface groups. The host reads
     * each branch as the caller; the authenticated host supplies the model family.
     */
    compareToBase: compareToBase.optional(),
    /**
     * Design options stored as `option` lineage copies (`role: "option"` in `lineages/roles.ts`) forked from the
     * current model's lineage at its current revision (`checks.compareOptions`, #2262): `true` to auto-discover
     * open/frozen child `option` copies (up to 4), or 1 to 4 explicit copy lineage ids or exact names. The
     * authenticated host reads each copy as the caller, enforces `role === "option"` and matching base revision
     * fail-closed, and strips private notes.
     */
    optionCopies: z.union([z.literal(true), z.array(text(120)).min(1).max(4)]).optional(),
    /**
     * Intervening-editor guard for saved option review sheets (`branches.savedVersionGuard`, #2353 / #3485):
     * verifies the option branch is at the declared saved version and that no other actor committed edits
     * between the previous saved version (or branch fork base) and this save. Fail-closed on incomplete history.
     */
    savedVersionGuard: savedVersionGuard.optional(),
    /** Vertical mesh samples at explicit world XY points in mm. The host samples before the script runs. */
    linkedPoints: z.array(z.object({ xMm: z.number().finite(), yMm: z.number().finite() }).strict()).min(1).max(32).optional(),
    /**
     * Linked point clouds (#2272): `true` reads every cloud the host links to the model, or name them by link id.
     * The host checks each file against its digest and sends a bounded sample (`building.scanSlice`, `fitWalls`).
     */
    pointClouds: z.union([z.literal(true), z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "a point cloud link id such as site-scan")).min(1).max(8)]).optional(),
    /**
     * History for `ctx.edit({ type: "undo", revision })` (#1335): a revision number reads this
     * branch's history from that revision on; `true` reads its recent history (the last 100 saves).
     * The host reads it on the script's branch; the slice also holds every element it touched.
     */
    issuedAgain: z.literal(true).optional(),
    undo: z.union([z.number().int().min(1), z.literal(true)]).optional(),
    /**
     * The quantity change between two saved versions of this model (`cost.versionDelta`, #2274): each a
     * version id or its exact name from the Versions panel, earlier first. The host reads it before the
     * script runs, from the model's history; quantities only, never a price.
     */
    versionDelta: z.object({
      from: text(100),
      to: text(100),
      /** Every measure, not only each class's primary one. */
      all: z.boolean().optional(),
      /** Group by this classification system's codes. */
      system: text(100).optional(),
    }).strict().optional(),
    /**
     * As-built element differences with recorded reasons between two saved versions (or frozen gate
     * revisions) of this model (`documents.asBuiltDifferences`, #2261). Omit `to` to compare against
     * the current head. The host resolves snapshots and strips private notes fail-closed before the script runs.
     */
    asBuiltDifferences: z.object({
      from: text(100),
      to: text(100).optional(),
      elementIds: z.array(text(200)).min(1).max(2000).optional(),
      kinds: z.array(text(120)).min(1).max(100).optional(),
      levelIds: z.array(text(200)).min(1).max(100).optional(),
    }).strict().optional(),
    /**
     * Which construction stage some elements were in at saved revisions of this model (`schedule.stageAt`, #2350):
     * the element ids (the first 40 are read; the rest are reported as not assessed) and each revision as a saved
     * version's id or exact name from the Versions panel, or a revision number. The host reads them before the
     * script runs, from the model's history; it never restores a version.
     */
    stageAt: z.object({
      ids: z.array(text(200)).min(1).max(1000),
      at: z.array(z.union([text(100), z.number().int().min(0)])).min(1).max(10),
    }).strict().optional(),
    /**
     * A performance metrics milestone series across saved versions of this model (`documents.metricsSeries`, #2298):
     * the agreed metric set and an ordered list of milestones (each a saved version id or exact name from the
     * Versions panel, a revision number, or `{ label, at }`). The host resolves each saved version from the
     * model's history (`version_list`, `changed_between`, `state_at`) and evaluates the series before the
     * script runs. Never restores a version.
     */
    metricsSeries: z.object({
      set: z.object({
        id: z.string().min(1).max(64),
        label: z.string().max(120).optional(),
        metrics: z.array(z.object({
          id: z.string().min(1).max(64),
          read: z.enum(["quantity.total", "elements.count", "questions.count", "analysis.value"]),
          label: z.string().max(120).optional(),
          kinds: z.array(z.string().min(1).max(80)).min(1).max(20).readonly().optional(),
          measure: z.string().min(1).max(80).optional(),
          statuses: z.array(z.enum(["open", "answered", "assumed", "withdrawn", "declined", "not_in_scope"])).min(1).max(6).readonly().optional(),
          subject: z.string().min(1).max(200).optional(),
          analysis: z.string().min(1).max(120).optional(),
          quantity: z.string().min(1).max(60).optional(),
          key: z.string().min(1).max(80).optional(),
          mode: z.string().min(1).max(40).optional(),
        }).strict()).min(1).max(MAX_METRICS).readonly(),
      }).strict(),
      milestones: z.array(z.union([
        text(100),
        z.number().int().min(0),
        z.object({ label: text(120), at: z.union([text(100), z.number().int().min(0)]) }).strict(),
      ])).min(1).max(MAX_METRICS_SERIES_MILESTONES).readonly(),
    }).strict().optional(),
    /**
     * Risk report trend across saved versions of this model (`checks.riskTrend`, #2282):
     * ordered list of saved version ids or exact names from the Versions panel (2 to 10, earlier first),
     * plus optional `sources`, `bucket`, `levels`, `rooms`, `units` and `maxBuckets`. The host evaluates
     * each saved snapshot with the same `evaluateRiskReport` engine before the script runs; it never
     * restores a version or edits the model.
     */
    riskTrend: z.object({
      versions: z.array(text(100)).min(2).max(10),
      sources: z.array(z.enum(["clashes", "questions:open", "ruleset:default", "ruleset:coordination", "ruleset:documents", "ruleset:issue", "ruleset:constructability"])).min(1).max(7).optional(),
      bucket: z.enum(["room", "level"]).optional(),
      levels: z.array(text(120)).min(1).max(50).optional(),
      rooms: z.array(text(200)).min(1).max(200).optional(),
      units: z.enum(["imperial", "metric"]).optional(),
      maxBuckets: z.number().int().min(1).max(200).optional(),
    }).strict().optional(),
    /**
     * Draft from the shared view only: the host leaves every private note out
     * of what the script reads, as an outside reader would see the model, even
     * when the person running it may read them.
     */
    sharedOnly: z.boolean().optional(),
  })
  .strict();
export type ScriptReads = z.infer<typeof scriptReadsSchema>;

export const scriptPresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  title: text(120),
  /** Other names a search finds it by ("M3x10", "DIN 933 M3"). */
  aliases: z.array(text(80)).max(20).optional(),
  values: z.record(z.string().regex(SCRIPT_PARAMETER_NAME_PATTERN), scriptValueSchema),
});
export type ScriptPreset = z.infer<typeof scriptPresetSchema>;

export const scriptManifestSchema = z.object({
  kind: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) as z.ZodType<ScriptKind>,
  parameters: z.record(z.string().regex(SCRIPT_PARAMETER_NAME_PATTERN), scriptParameterSchema),
  presets: z.array(scriptPresetSchema).max(200).default([]),
  reads: scriptReadsSchema,
});
export type ScriptManifest = z.infer<typeof scriptManifestSchema>;
export type ScriptManifestInput = z.input<typeof scriptManifestSchema>;

/** An author as stored, read with 8b's tolerant reader (unknown providers kept). */
export const authorRefSchema = z.custom<AuthorRef>((v) => readAuthorRef(v).ok, { message: "an author: provider, subject and kind" });

export const scriptItemSchema = z.object({
  ...itemBase,
  key: z.string().regex(SCRIPT_KEY_PATTERN, "a script id such as acme.fcu_from_cut_sheet"),
  name: text(120),
  /** The script's own semver (what an approval and a part's provenance name). */
  version: semver,
  /** The version it was made from, when it is an edit of one. */
  parentVersion: semver.optional(),
  /** `typescript` (the kit's language). Open: a later builder may add one. */
  language: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  /** The kit version range it was written against (`>=0.1.0`). */
  kit: text(40),
  manifest: scriptManifestSchema,
  source: z.string().min(1).max(MAX_SCRIPT_SOURCE_CHARS),
  license: spdxExpression,
  authors: z.array(authorRefSchema).min(1).max(20),
});
export type ScriptItem = z.infer<typeof scriptItemSchema>;

/** What the kit allows a script module to import: the kit, nothing else. */
export const SCRIPT_KIT_MODULE = "@permitzip/bim-script";

const FORBIDDEN_SOURCE: readonly { readonly pattern: RegExp; readonly words: string }[] = [
  { pattern: /\bimport\s*\(/, words: "loads code at run time (import(...))" },
  { pattern: /\brequire\s*\(/, words: "loads code with require(...)" },
  { pattern: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/, words: "names the network" },
  { pattern: /\b(?:process|Deno|Bun)\s*\./, words: "reads the host process" },
  { pattern: /\bglobalThis\b/, words: "reaches the global object" },
  { pattern: /\b(?:eval|Function)\s*\(/, words: "builds code at run time" },
  { pattern: /\bnew\s+Function\b/, words: "builds code at run time" },
  { pattern: /\bDate\b/, words: "reads the clock (Date), so its output would change run to run" },
  { pattern: /\bMath\s*\.\s*random\b/, words: "uses Math.random; use the kit's seeded random" },
  { pattern: /\b(?:setTimeout|setInterval|setImmediate|queueMicrotask)\b/, words: "uses timers" },
  { pattern: /\bperformance\s*\./, words: "reads the clock (performance)" },
];

/**
 * Static checks on a script's source, in words (install-time conformance
 * and the kit's `check`): imports only the kit, no run-time code loading,
 * no network, process, clock, randomness or timers. Not a sandbox: the
 * runner contract is the boundary; this catches the honest mistakes and the
 * obvious hostile ones before anything runs.
 */
export function scriptSourceIssues(source: string): string[] {
  const out: string[] = [];
  if (source.length > MAX_SCRIPT_SOURCE_CHARS) out.push(`is ${source.length} characters; a script holds at most ${MAX_SCRIPT_SOURCE_CHARS}.`);
  const code = stripCommentsAndStrings(source);
  for (const m of source.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']/gm)) {
    if (m[1] !== SCRIPT_KIT_MODULE) out.push(`imports "${m[1]}"; a script imports only ${SCRIPT_KIT_MODULE}.`);
  }
  for (const m of source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push(`imports "${m[1]}" for its side effects; a script imports only ${SCRIPT_KIT_MODULE}.`);
  for (const rule of FORBIDDEN_SOURCE) if (rule.pattern.test(code)) out.push(rule.words + ".");
  return out;
}

/** One static finding with its 1-based line (0: the whole script). */
export interface ScriptSourceFinding {
  readonly line: number;
  readonly message: string;
}

/** `scriptSourceIssues` with the line each one is on, for an author fixing them. */
export function scriptSourceFindings(source: string): ScriptSourceFinding[] {
  const out: ScriptSourceFinding[] = [];
  if (source.length > MAX_SCRIPT_SOURCE_CHARS) out.push({ line: 0, message: `The script is ${source.length} characters; a script holds at most ${MAX_SCRIPT_SOURCE_CHARS}.` });
  const lineAt = (index: number) => source.slice(0, index).split("\n").length;
  for (const m of source.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']/gm)) {
    if (m[1] !== SCRIPT_KIT_MODULE) out.push({ line: lineAt(m.index + m[0].search(/\S/)), message: `It imports "${m[1]}"; a script imports only ${SCRIPT_KIT_MODULE}.` });
  }
  for (const m of source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) out.push({ line: lineAt(m.index + m[0].search(/\S/)), message: `It imports "${m[1]}" for its side effects; a script imports only ${SCRIPT_KIT_MODULE}.` });
  const code = stripCommentsAndStrings(source).split("\n");
  for (const rule of FORBIDDEN_SOURCE) {
    const at = code.findIndex((l) => rule.pattern.test(l));
    if (at >= 0) out.push({ line: at + 1, message: `It ${rule.words}.` });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** Code for source diagnostics, preserving all offsets and newlines. Comments become
 * whitespace. A string or regexp keeps its opening delimiter, not its contents. */
export function scriptCodeAtSourceOffsets(source: string): string {
  return stripCommentsAndStrings(source, true);
}

/** A diagnostic that reads annotations needs real line comments and static
 * strings, with their source offsets. Keep expressions in template strings
 * visible only in this mode. The runner's export scan still masks them. */
export function scriptSourceParts(source: string): {
  readonly code: string;
  readonly lineComments: ReadonlyMap<number, string>;
  readonly strings: ReadonlyMap<number, string>;
} {
  const parts = { lineComments: new Map<number, string>(), strings: new Map<number, string>() };
  const code = stripCommentsAndStrings(source, true, parts);
  return { code, ...parts };
}

/** Locate both keywords without confusing a label or a comment with code.
 * The checker and runner use these same offsets so a comment or line break
 * between the tokens neither breaks binding nor moves later diagnostics. */
export function scriptDefaultExport(source: string): { readonly exportAt: number; readonly defaultAt: number; readonly definesScript: boolean } | null {
  const code = scriptCodeAtSourceOffsets(source);
  // A helper declaration can end immediately before the export, without a semicolon.
  const match = /(?:^|[;}])[ \t]*export\s+default\b/m.exec(code);
  if (!match) return null;
  const end = match.index + match[0].length;
  return {
    exportAt: match.index + match[0].indexOf("export"),
    defaultAt: end - "default".length,
    definesScript: /^\s*defineScript\s*\(/.test(code.slice(end)),
  };
}

/** In the export scan, skip a regexp literal where an expression can start.
 * A slash after an ordinary operand is division. Never scan past the line. */
function patternEnd(source: string, slash: number, previous: number): number {
  if (previous >= 0 && !"=([{,:;!?&|~^%*<>".includes(source.charAt(previous))
    && !/\breturn$/.test(source.slice(Math.max(0, previous - 6), previous + 1))) return slash;
  let inClass = false;
  for (let i = slash + 1; i < source.length; i++) {
    const c = source[i];
    if (c === "\n" || c === "\r") return i;
    if (c === "\\" && source[i + 1] !== "\n" && source[i + 1] !== "\r") i++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return i + 1;
  }
  // Leave malformed literals to syntax checking without rescanning their contents.
  return source.length;
}

/** Source with comments and string bodies blanked, so a word inside a label never trips a rule (an import's module name is read from the raw text). Newlines stay, so lines keep their numbers. */
function stripCommentsAndStrings(source: string, keepOffsets = false, parts?: { lineComments: Map<number, string>; strings: Map<number, string> }): string {
  const templates: number[] = []; // unmatched braces inside each nested template expression
  let out = "";
  let i = 0;
  let previous = -1;
  const conditions: boolean[] = [];
  let conditionEnd = -1;
  const skip = (to: number) => {
    for (; i < to && i < source.length; i++) if (!keepOffsets && source[i] === "\n") out += "\n";
  };
  while (i < source.length) {
    const start = i;
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      parts?.lineComments.set(start, source.slice(start, i));
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      skip(end < 0 ? source.length : end + 2);
    } else if (c === '"' || c === "'" || c === "`" || (c === "}" && templates.at(-1) === 0)) {
      const continuation = c === "}";
      if (continuation) templates.pop();
      const quote = continuation ? "`" : c;
      if (!keepOffsets) out += " ";
      i++;
      while (i < source.length && source[i] !== quote) {
        if (parts && quote === "`" && source[i] === "$" && source[i + 1] === "{") {
          templates.push(0);
          i++;
          break;
        }
        if (!keepOffsets && source[i] === "\n") out += "\n";
        i += source[i] === "\\" ? 2 : 1;
      }
      if (!continuation && source[i] === quote) parts?.strings.set(start, source.slice(start + 1, i));
      i++;
      previous = i - 1;
    } else {
      const depth = templates.at(-1);
      if (depth !== undefined && (c === "{" || c === "}")) templates[templates.length - 1] = depth + (c === "{" ? 1 : -1);
      if (keepOffsets) {
        // A slash after a control header can start a regexp statement. A slash
        // after an ordinary call still divides its result. Track nested calls.
        if (c === "(") conditions.push(/(?:^|[^\w$.])(?:if|while|for)$/.test(source.slice(Math.max(0, previous - 5), previous + 1)));
        else if (c === ")" && conditions.pop()) conditionEnd = i;
        if (c === "/") i = patternEnd(source, i, previous === conditionEnd ? -1 : previous);
      }
      if (i === start) {
        if (keepOffsets && !/\s/.test(c ?? "")) previous = i;
        out += c;
        i++;
        continue;
      }
      previous = i - 1;
    }
    if (keepOffsets) {
      // Comments count as whitespace. A literal is still a value: default "x"
      // followed by a separate defineScript call must fail the shape check.
      const blank = source.slice(start, i).replace(/[^\n]/g, " ");
      out += (c === "/" && (next === "/" || next === "*")) || (parts && c === "}") ? blank : c + blank.slice(1);
    }
  }
  return out;
}
