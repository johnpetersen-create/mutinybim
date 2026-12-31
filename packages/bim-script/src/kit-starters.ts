// SPDX-License-Identifier: Apache-2.0
import {
  checkUnconfirmedStarterValues, extendStarterStamp, readStarterTrace, STARTER_FIELDS, STARTER_ID_PATTERN, STARTER_RULE_SOURCES, STARTER_SAME_WITHIN_MM, STARTER_TRACE_KEY, STARTER_TRACE_VERSION,
  starterRuleProblems, starterValueBasis, starterValueText,
  type StarterField, type StarterRule, type StarterRuleSource, type StarterStampField, type StarterTraceRead, type StarterValueKind,
  type UnconfirmedStarterValue, type UnconfirmedStarterValuesOptions, type UnconfirmedStarterValuesReport,
} from "@permitzip/bim-pack-architecture";
import type { ValueBasis } from "@permitzip/bim-kernel/basis";
import { unitSystemOf } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onWorking, onWorkingIfAny, withWorkingEdits } from "./working";

/**
 * Building-type starters (#2264), in a script: a rule table, the values the
 * person gave, and a trace of which one set each value the starter wrote.
 * The table and the trace's stamp are the Architecture add-on's
 * (`building-starters.ts`), so a sheet reads the same trace live.
 *
 * ```ts
 * const rules = starters.rules([{ id: "bay.clear_height", value: units.ft(32), source: "firm" }]);
 * const s = starters.begin(ctx, { starter: "warehouse_bay", rules, given: { "bay.clear_height": undefined } });
 * const wall = building.wall(ctx, { ..., height: s.value("bay.clear_height") as Measure });
 * s.set(wall, "height", "bay.clear_height");
 * ctx.report("Rule trace", s.finish().trace);
 * ```
 */

/** One rule as a script writes it: a length as a measure (`units.ft(32)`), a plain number, or words. */
export interface StarterRuleSpec {
  readonly id: string;
  readonly value: Measure | number | string;
  /** Where it comes from: `firm` (the firm's standard), `code` (give `cite`) or `rule_of_thumb`. */
  readonly source: StarterRuleSource;
  /** For a code rule: the table and edition, in our words (a space use's `ventilationCite` from building.spaceUses). */
  readonly cite?: string;
  readonly label?: string;
}

/** A checked rule table (`starters.rules`). */
export interface StarterRules {
  readonly kind: "starter_rules";
  readonly rules: readonly StarterRule[];
}

export interface StarterBeginSpec {
  /** The starter's name, stamped on everything it writes (`warehouse_bay`). */
  readonly starter: string;
  readonly rules: StarterRules;
  /**
   * The values the person gave, by rule id (or by an id of their own for a
   * value no rule covers, such as `bay.count`). A given value always wins over
   * the rule. Leave an id out, or pass `undefined`, to use the rule: an empty
   * text or a length of zero is refused, never read as "use the rule".
   */
  readonly given?: Readonly<Record<string, Measure | number | string | undefined>>;
}

/** One value the starter wrote, as the trace lists it. */
export interface StarterTraceLine {
  readonly elementId: string;
  readonly field: StarterField;
  /** As written: a length as a measure in mm, a number, or words. */
  readonly value: Measure | number | string;
  /** The value as a drawing prints it, in the model's units (`32'-0"`). */
  readonly text: string;
  /** `given`, or the id of the rule that set it. */
  readonly from: string;
  readonly key: string;
  readonly source: StarterRuleSource | "given";
  readonly cite?: string;
  /** The value basis it would carry (not stored until every peer reads value bases). */
  readonly basis: ValueBasis;
}

/** One rule or given value and how many fields it set in this run. A rule the person overrode reads `overridden`. */
export interface StarterRuleUse {
  readonly id: string;
  readonly from: "given" | "rule";
  readonly source: StarterRuleSource | "given";
  readonly cite?: string;
  readonly value: Measure | number | string;
  /** The value as a drawing prints it, in the model's units. */
  readonly text: string;
  /** For a rule the person gave a value for: the rule's own value, which was not used. */
  readonly overridden?: Measure | number | string;
  readonly set: number;
}

export interface StarterFinish {
  readonly starter: string;
  readonly trace: readonly StarterTraceLine[];
  readonly rules: readonly StarterRuleUse[];
}

export interface StarterSession {
  /** The value for an id: the person's if given, else the rule's. An unknown id stops the script and lists the known ones. */
  value(id: string): Measure | number | string;
  /** Whether the value for an id was given or comes from the rule. */
  from(id: string): "given" | "rule";
  /** Record that the starter set this element's field to the value for `id`. Each element's field is traced once. */
  set(elementId: string, field: StarterField, id: string): void;
  /** What has been recorded so far, in the order it was set. */
  trace(): readonly StarterTraceLine[];
  /**
   * Check every recorded value against the model as the script has it (a wall
   * that isn't the height the trace says stops the script), then stamp each
   * element with its trace. Call once, after the last element is placed.
   */
  finish(): StarterFinish;
}

/** What a script reads back from the model (`starters.read`). */
export type StarterRead = StarterTraceRead;
export type { UnconfirmedStarterValue, UnconfirmedStarterValuesOptions, UnconfirmedStarterValuesReport };

const RULE_KEYS = knownOptionKeys<StarterRuleSpec>({ id: true, value: true, source: true, cite: true, label: true });
const BEGIN_KEYS = knownOptionKeys<StarterBeginSpec>({ starter: true, rules: true, given: true });
const READ_KEYS = knownOptionKeys<{ starter?: string }>({ starter: true });
const UNCONFIRMED_KEYS = knownOptionKeys<UnconfirmedStarterValuesOptions>({ starter: true, sources: true, includeValueBasis: true });
const isMeasure = (v: unknown): v is Measure => v !== null && typeof v === "object" && "kind" in v && "value" in v;

function stored(where: string, v: Measure | number | string): { value: number | string; kind: StarterValueKind } {
  if (typeof v === "string") return { value: v, kind: "text" };
  if (typeof v === "number") return { value: v, kind: "number" };
  if (isMeasure(v)) {
    if (v.kind !== "length") throw new ScriptRunError(`${where} is a ${v.kind}; a starter's measures are lengths (units.ft(32), units.mm(200)). Give other values as plain numbers or words.`);
    // Kept to the thousandth of a millimetre, as the kernel keeps lengths (12 192 mm, not 12 192.000000000002).
    return { value: Math.round(measureIn(v, "mm") * 1000) / 1000, kind: "length" };
  }
  throw new ScriptRunError(`${where} isn't a length, a number or words.`);
}

const shown = (value: number | string, kind: StarterValueKind): Measure | number | string => (kind === "length" ? measure("length", value as number, "mm") : value);

export const starters = {
  /**
   * A checked rule table. Each rule has an id, a value and a source: `firm`,
   * `code` (with `cite`) or `rule_of_thumb`. A rule with no source, a code rule
   * with no citation, a repeated id or a length of zero stops the script.
   */
  rules(list: readonly StarterRuleSpec[]): StarterRules {
    if (!Array.isArray(list)) throw new ScriptRunError("starters.rules takes a list of rules: [{ id, value, source }].");
    const rules = list.map((spec: StarterRuleSpec, i): StarterRule => {
      if (spec === null || typeof spec !== "object") throw new ScriptRunError(`starters.rules: rule ${i + 1} isn't { id, value, source }.`);
      assertKnownOptions(spec, RULE_KEYS, "starters.rules rule");
      const where = typeof spec.id === "string" && spec.id ? spec.id : `Rule ${i + 1}`;
      const v = spec.value === undefined || spec.value === null ? { value: Number.NaN, kind: "number" as const } : stored(where, spec.value);
      return { id: spec.id, value: v.value, kind: v.kind, source: spec.source, ...(spec.cite !== undefined ? { cite: spec.cite } : {}), ...(spec.label !== undefined ? { label: spec.label } : {}) };
    });
    const problems = starterRuleProblems(rules);
    if (problems.length) throw new ScriptRunError(`starters.rules: ${problems.join(" ")}`);
    return Object.freeze({ kind: "starter_rules", rules: Object.freeze(rules) });
  },

  /** Start a starter's run: the rule table, the values the person gave, and a trace to record what each one set. */
  begin(ctx: ScriptContext, spec: StarterBeginSpec): StarterSession {
    if (spec === null || typeof spec !== "object") throw new ScriptRunError("starters.begin takes { starter, rules, given }.");
    assertKnownOptions(spec, BEGIN_KEYS, "starters.begin");
    if (typeof spec.starter !== "string" || !STARTER_ID_PATTERN.test(spec.starter) || spec.starter.length > 80) throw new ScriptRunError(`starters.begin: the starter's name is lower case words joined by dots or underscores, such as warehouse_bay (got ${JSON.stringify(spec.starter)}).`);
    if (spec.rules?.kind !== "starter_rules") throw new ScriptRunError("starters.begin: pass the table starters.rules([...]) returned as rules.");
    const starter = spec.starter;
    const rules = new Map(spec.rules.rules.map((r) => [r.id, r] as const));
    const units = onWorkingIfAny(ctx, (model) => unitSystemOf(model)) ?? "imperial";
    const given = new Map<string, { value: number | string; kind: StarterValueKind }>();
    for (const [id, raw] of Object.entries(spec.given ?? {})) {
      if (raw === undefined) continue;
      if (!STARTER_ID_PATTERN.test(id) || id.length > 80) throw new ScriptRunError(`starters.begin: given value "${id}" needs an id of lower case words joined by dots or underscores, such as bay.clear_height.`);
      if (raw === null) throw new ScriptRunError(`starters.begin: given value ${id} is null. Leave it out (or pass undefined) to use the rule.`);
      const v = stored(`Given value ${id}`, raw);
      const rule = rules.get(id);
      if (v.kind === "text" && v.value.toString().trim() === "") throw new ScriptRunError(`starters.begin: given value ${id} is empty. Leave it out (or pass undefined) to use ${rule ? "the rule" : "no value"}.`);
      if (v.kind !== "text" && !Number.isFinite(v.value as number)) throw new ScriptRunError(`starters.begin: given value ${id} isn't a finite number.`);
      if (v.kind === "length" && (v.value as number) <= 0) throw new ScriptRunError(`starters.begin: given value ${id} is ${starterValueText(v.value, v.kind, units)}. A given length must be more than zero. Leave it out to use ${rule ? "the rule" : "no value"}.`);
      if (rule && rule.kind !== v.kind) throw new ScriptRunError(`starters.begin: given value ${id} is ${v.kind === "text" ? "words" : `a ${v.kind}`}, and the rule it overrides is ${rule.kind === "text" ? "words" : `a ${rule.kind}`}.`);
      given.set(id, v);
    }
    const lines: StarterTraceLine[] = [];
    const stamps = new Map<string, StarterStampField[]>();
    const uses = new Map<string, number>();
    let finished = false;
    const known = () => [...new Set([...given.keys(), ...rules.keys()])].sort().join(", ");
    const lookup = (id: string) => {
      const g = given.get(id);
      if (g) return { ...g, from: "given" as const, rule: rules.get(id) };
      const r = rules.get(id);
      if (r) return { value: r.value, kind: r.kind, from: "rule" as const, rule: r };
      throw new ScriptRunError(`This starter has no rule or given value "${id}". It has ${known() || "none"}.`);
    };
    const notFinished = (what: string) => {
      if (finished) throw new ScriptRunError(`starters: ${what} after finish(). Record every value before finishing.`);
    };
    return {
      value(id) {
        const v = lookup(id);
        return shown(v.value, v.kind);
      },
      from(id) {
        return lookup(id).from;
      },
      set(elementId, field, id) {
        notFinished("set");
        if (typeof elementId !== "string" || elementId === "") throw new ScriptRunError("starters set: give the id of the element the starter wrote.");
        const def = (STARTER_FIELDS as Readonly<Record<string, { kind: StarterValueKind }>>)[field];
        if (!def) throw new ScriptRunError(`starters set: "${field}" isn't a field a starter traces. It traces ${Object.keys(STARTER_FIELDS).join(", ")}.`);
        const v = lookup(id);
        if (def.kind !== v.kind) throw new ScriptRunError(`starters set: ${field} is ${def.kind === "text" ? "words" : `a ${def.kind}`}, and ${id} is ${v.kind === "text" ? "words" : `a ${v.kind}`}.`);
        const fields = stamps.get(elementId) ?? [];
        const prior = fields.find((f) => f.field === field);
        if (prior) throw new ScriptRunError(`starters set: ${elementId}'s ${field} is already traced (to ${prior.key}). Each element's field is traced once.`);
        const stamp: StarterStampField = v.from === "given"
          ? { field, key: id, from: "given", value: v.value }
          : { field, key: id, from: "rule", source: v.rule.source, ...(v.rule.cite ? { cite: v.rule.cite } : {}), value: v.value };
        fields.push(stamp);
        stamps.set(elementId, fields);
        uses.set(id, (uses.get(id) ?? 0) + 1);
        lines.push({
          elementId, field, value: shown(v.value, v.kind), text: starterValueText(v.value, v.kind, units), from: v.from === "given" ? "given" : id, key: id,
          source: v.from === "given" ? "given" : v.rule.source, ...(stamp.cite ? { cite: stamp.cite } : {}), basis: starterValueBasis(stamp),
        });
      },
      trace() {
        return [...lines];
      },
      finish() {
        notFinished("finish");
        if (stamps.size === 0) throw new ScriptRunError("starters finish: nothing was traced. Record each value the starter wrote with set(elementId, field, id).");
        const ids = [...stamps.keys()].sort();
        const writes: { elementId: string; value: string }[] = [];
        onWorking(ctx, "starters finish", (model) => {
          for (const elementId of ids) {
            const el = model.elements[elementId];
            if (!el) throw new ScriptRunError(`starters finish: ${elementId} isn't in the model. Trace an element after the script places it.`);
            const fields = stamps.get(elementId) ?? [];
            for (const f of fields) {
              const now = STARTER_FIELDS[f.field].read(el);
              const kind = STARTER_FIELDS[f.field].kind;
              if (now === null) throw new ScriptRunError(`starters finish: ${elementId} is a ${el.kind}, which has no ${f.field} a starter can read. Trace a field this element has.`);
              const same = typeof now === "number" && typeof f.value === "number" ? (kind === "length" ? Math.abs(now - f.value) <= STARTER_SAME_WITHIN_MM : now === f.value) : now === f.value;
              if (!same) throw new ScriptRunError(`starters finish: ${elementId}'s ${f.field} is ${starterValueText(now, kind, units)} in the model, but the trace says ${f.key} set it to ${starterValueText(f.value, kind, units)}. Build it with the value s.value("${f.key}") gives.`);
            }
            try {
              writes.push({ elementId, value: extendStarterStamp(el, { v: STARTER_TRACE_VERSION, starter, fields }) });
            } catch (error) {
              throw new ScriptRunError(`starters finish: ${elementId}: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        });
        withWorkingEdits(ctx, "starters finish", () => {
          for (const { elementId, value } of writes) {
            ctx.edit({ type: "set_element_values", elementIds: [elementId], values: { [STARTER_TRACE_KEY]: value } });
          }
        });
        finished = true;
        const ruleUses: StarterRuleUse[] = [...new Set([...rules.keys(), ...given.keys()])].sort().map((id) => {
          const v = lookup(id);
          const r = rules.get(id);
          return {
            id, from: v.from, source: v.from === "given" ? "given" : v.rule.source, ...(v.from === "rule" && r?.cite ? { cite: r.cite } : {}),
            value: shown(v.value, v.kind), text: starterValueText(v.value, v.kind, units), ...(v.from === "given" && r ? { overridden: shown(r.value, r.kind) } : {}), set: uses.get(id) ?? 0,
          };
        });
        return { starter, trace: [...lines], rules: ruleUses };
      },
    };
  },

  /**
   * The starter traces stamped in the model, each value compared with the
   * element as it is now (`as_written`, `changed`, or `unreadable`), and
   * grouped by the rule or given value that set it. Reads every element, so
   * the script needs `reads: { all: true }`; a partial read is refused rather
   * than taken for the whole model.
   */
  read(ctx: ScriptContext, opts: { readonly starter?: string } = {}): StarterRead {
    assertKnownOptions(opts, READ_KEYS, "starters.read");
    if (opts.starter !== undefined && (typeof opts.starter !== "string" || !STARTER_ID_PATTERN.test(opts.starter))) throw new ScriptRunError(`starters.read: "${String(opts.starter)}" isn't a starter name. Leave starter out to read every starter, or give one such as warehouse_bay.`);
    return onCompleteWorking(ctx, "starters.read", (model) => readStarterTrace(model.elements, opts),
      "starters.read reads every element a starter may have stamped, and this run reads only part of the model. Set reads: { all: true } and run the script again.");
  },

  /** The sources a rule can name. */
  sources(): readonly StarterRuleSource[] {
    return STARTER_RULE_SOURCES;
  },

  /**
   * Pre-issue check listing every value still at `assumed` or `rule_of_thumb`:
   * scans stamped starter trace fields (excluding `given`, `firm`, and `code` by
   * default, and excluding values a person has since changed beyond 0.5 mm) and
   * any recorded `element.valueBasis` entries at `assumed` or `rule_of_thumb`.
   * Needs `reads: { all: true }`; a partial read is refused.
   */
  unconfirmedValues(ctx: ScriptContext, spec: UnconfirmedStarterValuesOptions = {}): UnconfirmedStarterValuesReport {
    if (spec === null || typeof spec !== "object") throw new ScriptRunError("starters.unconfirmedValues takes an optional options object: { starter?, sources?, includeValueBasis? }.");
    assertKnownOptions(spec, UNCONFIRMED_KEYS, "starters.unconfirmedValues");
    if (spec.starter !== undefined && (typeof spec.starter !== "string" || !STARTER_ID_PATTERN.test(spec.starter))) {
      throw new ScriptRunError(`starters.unconfirmedValues: "${String(spec.starter)}" isn't a starter name. Leave starter out to check every starter, or give one such as warehouse_bay.`);
    }
    if (spec.sources !== undefined) {
      if (!Array.isArray(spec.sources)) throw new ScriptRunError(`starters.unconfirmedValues: sources must be a list of ${STARTER_RULE_SOURCES.join(", ")}.`);
      for (const src of spec.sources) {
        if (!(STARTER_RULE_SOURCES as readonly unknown[]).includes(src)) {
          throw new ScriptRunError(`starters.unconfirmedValues: unknown source ${JSON.stringify(src)}. Use one of ${STARTER_RULE_SOURCES.join(", ")}.`);
        }
      }
    }
    if (spec.includeValueBasis !== undefined && typeof spec.includeValueBasis !== "boolean") {
      throw new ScriptRunError("starters.unconfirmedValues: includeValueBasis must be true or false.");
    }
    return onCompleteWorking(
      ctx,
      "starters.unconfirmedValues",
      (model) => checkUnconfirmedStarterValues(model, spec),
      "starters.unconfirmedValues reads every element a starter may have stamped, and this run reads only part of the model. Set reads: { all: true } and run the script again.",
    );
  },
};
