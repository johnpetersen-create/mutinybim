import { drawingCaps } from "../../annotation/drawing-caps";
import { phaseMembership, type SchedulePhase } from "../phase";
import { unitSystemOf } from "../../display-units";
import {
  BUILTIN_PROFILES,
  formatter,
  KINDS,
  PROFILE_METRIC_MM,
  PROFILE_US_FEET_INCHES,
  toSI,
  displayUnit,
  pinnedForProfile,
  unitAllowed,
  UNITS,
  type AggregationRule,
  type DisplayProfile,
  type Kind,
  type Measure,
  type Precision,
  type Quantity,
  type UnitCode,
} from "@permitzip/bim-units";
import {
  formulaEngine,
  inputsFromRows,
  type CellValue as FormulaCellValue,
  type CompiledFormula,
  type FormulaSchema,
  type FormulaType,
  type FormulaValue,
  type NamedCalculationSignature,
  type RowValues,
  type ValueColumn,
} from "@permitzip/bim-formula";
import { fieldProviderRegistry } from "../../fields/providers";
import { builtinRegistry } from "../../registry/builtin";
import { buildClassIndex, recognizes } from "../../registry/recognition";
import type { ObjectClass, Registry, RelationshipDef } from "../../registry/types";
import { mergePolicyDependencies, modelPolicyFor, policyDependencyChanged, policyForModel, type PolicyContext, type PolicyDependency } from "../../policy/context";
import { livePartType } from "../../parts";
import { elementOrder, elementsOfKind, isLiveElement } from "../../store";
import { connectorEndsTable } from "../../kinds/ends";
import type { BimElement, ElementKind, ModelState } from "../../types";
import { scheduleColumnPin, type ScheduleColumnDef, type ScheduleDefinitionV2, type SchedulePin } from "../definition";
import { compileScheduleFilter, filterValueProblem, type CellPredicate } from "../filter-list";
import { planFieldEdit, type CellEditPlan, type ScheduleCellEdit, type TypeEditDraft } from "./edit";
import { V1_SCHEDULE_PROFILE_ID } from "./v1";
import { FieldReaders, resolveStep, storedValueFits, type Elements, type FieldType, type PathReader } from "./fields";
import { CAPITALS_SCHEDULE_PROFILE_ID, columnText } from "./cell-text";
import { cellAt, rebuildColumn, toColumnValues } from "./column-values";
import { compareScheduleRows, modelGroupKey, sameGroupThrough, sameScheduleOrder, scheduleSortKeys } from "./row-order";
import { isStaticScheduleDefinition, openStaticSchedule, validateStaticScheduleDefinition } from "./static-rows";
import { ScheduleDefinitionError, type CellValue, type ColumnId, type ColumnValues, type RowGroup, type RowHighlight, type RowKey, type RowPatch, type RowSet, type RowSetColumn, type RowUpsert, type ScheduleChange, type ScheduleProblem } from "./types";

export { ScheduleDefinitionError };

/**
 * The v2 row engine (SCHEDULES-PLAN §6).
 *
 * `openSchedule` builds every row once (columnar formula evaluation, one
 * class-index pass) and keeps, per row, the element ids its values were read
 * from. `apply` re-reads only rows whose read set a change touched, plus rows
 * whose element now does or doesn't belong. It reads by id and never scans
 * the model: membership is re-tested only for the changed elements, the
 * order is patched by binary insertion, and totals re-add the kept columns.
 *
 * Dependencies no read set can see (a relationship that walks the network,
 * the v1 live electrical fields) follow their declared `DependencySignature`:
 * a change of that kind re-reads every row of the schedule. That is correct,
 * and bounded by the schedule's rows, never the model.
 */

/** What the engine reads: elements (connections and settings are optional; network relationships read connections through their providers, and display units follow settings.units when no explicit profile is set). */
export type ScheduleModel = Pick<ModelState, "elements"> & {
  readonly modelId?: ModelState["modelId"];
  readonly connections?: ModelState["connections"];
  readonly settings?: ModelState["settings"];
};

export interface ScheduleEngineContext {
  /** Group by grid precision for interactive reads and edits. Other consumers use the printed schedule. */
  readonly grid?: boolean;
  /** A paper table has the view properties but no view id. A live list reads the view itself. */
  readonly phase?: SchedulePhase;
  readonly viewId: string;
  readonly revision: number;
  /** Classes, fields and relationships. Absent: the kernel's built-in registry. */
  readonly registry?: Registry;
  /** Optional read-only firm/project policy snapshot for policy-dependent calculated fields. */
  readonly policy?: PolicyContext;
}

/** Relationships whose loads are already counted at the other end: a total over them would count twice. */
const COUNTED_AT_TARGET: Readonly<Record<string, string>> = {
  serves: "Served loads are already counted on the fixtures",
};

/** Element kinds that carry the network a `connections` dependency walks. */
export const NETWORK_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>(["run_segment", "run_fitting", "riser_segment", "service_link", "mep_system", "load_point"]);

type StorageType = ColumnValues["type"];

interface Highlighter {
  readonly formula: CompiledFormula;
  readonly tone: RowHighlight["tone"];
  readonly reason: string;
}

interface ColumnPlan {
  readonly def: ScheduleColumnDef;
  readonly out: RowSetColumn;
  readonly storage: StorageType;
  readonly kind?: Kind;
  /** field / parameter columns. */
  readonly path?: string;
  /** formula / aggregate columns. */
  readonly formula?: CompiledFormula;
  /** expand columns. */
  readonly expand?: { readonly relationship: RelationshipDef; readonly paths: readonly string[]; readonly columns: readonly RowSetColumn[] };
  readonly highlights: readonly Highlighter[];
  /** How the column totals; null: it doesn't. */
  readonly totalRule: AggregationRule | null;
  /** The record each element's value belongs to (`FieldDef.sharedBy`): a combined row and a total fold it once per key. */
  readonly sharedBy?: (el: BimElement, elements: Elements) => string | null;
}

const EMPTY_READS: readonly string[] = [];
const EMPTY_CHILDREN: ReadonlyMap<ColumnId, RowSet> = new Map();
const EMPTY_VARYING: ReadonlySet<ColumnId> = new Set();

interface Row {
  readonly key: RowKey;
  readonly el: BimElement;
  readonly elementId: string;
  readonly elementIds: readonly string[];
  readonly classId: string | null;
  readonly cells: CellValue[];
  readonly varying: ReadonlySet<ColumnId>;
  readonly reads: readonly string[];
  readonly children: ReadonlyMap<ColumnId, RowSet>;
  readonly highlights: Map<ColumnId, RowHighlight>;
  readonly sortKeys: readonly (number | string | null)[];
  readonly groupKeys: readonly string[];
  readonly slot: number;
}

/** One printed row: an element row, or several combined (itemize off). */
interface OutRow {
  readonly key: RowKey;
  readonly elementId: string;
  readonly elementIds: readonly string[];
  readonly cells: readonly CellValue[];
  readonly varying: ReadonlySet<ColumnId>;
  readonly children: ReadonlyMap<ColumnId, RowSet>;
  readonly highlights: ReadonlyMap<ColumnId, RowHighlight>;
  readonly groupKeys: readonly string[];
}

/**
 * What a schedule reads off the model to build its rows (#1289): the element
 * kinds its rows come from and its fields depend on, whether it follows
 * connections, and `whole` when it can read anything (a live v1 field, a class
 * recognised by no kind). A caller holding only part of the model (a script's
 * reads slice) checks it holds these before trusting a value: the same engine
 * on less of the model prints a smaller number than the sheet.
 */
export interface ScheduleReads {
  readonly kinds: readonly string[];
  readonly connections: boolean;
  readonly whole: boolean;
  /** Policy topics read by any column/filter/sort/group field in this schedule. Absent when policy-independent. */
  readonly policy?: PolicyDependency;
}

export interface ScheduleSession {
  readonly definition: ScheduleDefinitionV2;
  /** What the rows and their fields read off the model; absent: nothing beyond the definition (a static table). */
  reads?(): ScheduleReads;
  /** Opaque destinations of a writable column, so mappings can detect aliases regardless of column IDs. */
  writeKeys?(columnId: ColumnId): readonly string[];
  /** Non-total member values that differ despite matching rendered text. For exact numeric reads. */
  rawDifferences?(key: RowKey): ReadonlySet<ColumnId>;
  rows(): RowSet;
  /** `count` rows from `offset` at the current revision (a scroll fetch); cost is the window, not the schedule. Groups and totals stay whole. */
  window(offset: number, count: number): RowSet;
  /**
   * True when this change stores another kind of value than a column was typed
   * for (text under a name that held only numbers, or the reverse). A patch
   * can't retype or lock a column, so the host opens the schedule again instead
   * of applying it. Costs the changed elements.
   */
  needsReopen?(change: ScheduleChange): boolean;
  apply(change: ScheduleChange): RowPatch;
  /** The substituted expression behind a formula or aggregate cell ("199 MBH × 1000 = 199,000 Btu/h"), null when it has none. */
  explain(rowKey: RowKey, columnId: ColumnId): string | null;
  /** The model commands a cell edit becomes (through the field's writer), and what to ask first for a type-scope edit. Commits nothing. */
  planEdit(edit: ScheduleCellEdit, draft?: TypeEditDraft): CellEditPlan;
}

// ---------------------------------------------------------------- plan

function formulaTypeOf(t: FieldType): FormulaType | undefined {
  if (t.valueType === "quantity") return t.kind && t.unit ? { type: "quantity", kind: t.kind, unit: t.unit } : undefined;
  if (t.valueType === "boolean") return { type: "boolean" };
  return { type: "text" };
}

/** Default offered by the schedule builder, scripts and the row engine.
 * A field can veto a total even when its quantity kind normally adds. */
export function scheduleAggregation(valueType: string, kind?: Kind, fieldRule?: AggregationRule): AggregationRule {
  return valueType === "quantity" && kind ? fieldRule ?? KINDS[kind].aggregation.default : "none";
}

function storageOf(t: FieldType): StorageType {
  return t.valueType === "quantity" ? "quantity" : t.valueType === "boolean" ? "boolean" : "text";
}

function aggregateExpression(fn: string, relationship: string, path: string | undefined): string {
  if (fn === "count") return path ? `count(${relationship}, {${path}})` : `count(${relationship})`;
  return `${fn}(${relationship}, {${path ?? "mark"}})`;
}

// ---------------------------------------------------------------- pins

function prop(o: unknown, key: string): unknown {
  return typeof o === "object" && o !== null && key in o ? (o as Record<string, unknown>)[key] : undefined;
}

function isKind(k: unknown): k is Kind {
  return typeof k === "string" && Object.prototype.hasOwnProperty.call(KINDS, k);
}

function operandType(v: unknown): FormulaType | null {
  const valueType = prop(v, "valueType");
  if (valueType === "text") return { type: "text" };
  if (valueType === "boolean") return { type: "boolean" };
  if (valueType !== "quantity") return null;
  const kind = prop(v, "kind");
  const unit = prop(v, "unit");
  if (!isKind(kind) || !isUnitOf(kind, unit)) return null;
  return { type: "quantity", kind, unit };
}

function isUnitOf(kind: Kind, unit: unknown): unit is UnitCode {
  return typeof unit === "string" && unitAllowed(kind, unit);
}

/**
 * The named calculations a schedule may call: only what the model pinned, so
 * a firm edit to the library never changes an issued print (§3a). The pinned
 * body is the library item (`{name}` reads a parameter); the formula engine
 * reads parameters as bare names.
 */
function pinnedCalculations(pins: readonly SchedulePin[] | undefined): { readonly calculations: ReadonlyMap<string, NamedCalculationSignature>; readonly problems: readonly ScheduleProblem[] } {
  const calculations = new Map<string, NamedCalculationSignature>();
  const revisions = new Map<string, number>();
  const problems: ScheduleProblem[] = [];
  for (const pin of pins ?? []) {
    if (pin.type !== undefined && pin.type !== "formula") continue;
    const key = prop(pin.body, "key");
    const expression = prop(pin.body, "expression");
    const result = operandType(prop(pin.body, "result"));
    const rawParams = prop(pin.body, "params") ?? [];
    const params: { name: string; type: FormulaType }[] = [];
    let readable = typeof key === "string" && typeof expression === "string" && result !== null && Array.isArray(rawParams);
    if (readable && Array.isArray(rawParams)) {
      for (const p of rawParams) {
        const name = prop(p, "name");
        const type = operandType(prop(p, "type"));
        if (typeof name !== "string" || !type) readable = false;
        else params.push({ name, type });
      }
    }
    if (!readable || typeof key !== "string" || typeof expression !== "string" || !result) {
      problems.push({ code: "pin", message: `The model's copy of ${typeof key === "string" ? key : pin.id} isn't a calculation a schedule can read. Update it from the library.` });
      continue;
    }
    const prior = revisions.get(key);
    if (prior !== undefined && prior !== pin.revision) {
      problems.push({ code: "pin", message: `${key} is pinned twice (revisions ${prior} and ${pin.revision}); keep one.` });
      continue;
    }
    revisions.set(key, pin.revision);
    const names = new Set(params.map((p) => p.name));
    calculations.set(key, { id: key, params, result, expression: expression.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => (names.has(name) ? name : whole)) });
  }
  return { calculations, problems };
}

class Planner {
  readonly problems: ScheduleProblem[] = [];
  readonly relationships = new Set<string>();
  readonly fieldDeps: Array<NonNullable<PathReader["deps"]>> = [];
  /** Paths that read values no field declares, typed from the values when the schedule opened. */
  readonly stored = new Map<string, PathReader>();
  /** Parameters opened without a declaration: mapped to the categories that would declare them, or null for any category. */
  readonly undeclaredParams = new Map<string, Set<string> | null>();
  coarse = false;

  private noteUndeclared(r: PathReader): void {
    const name = r.undeclaredParam;
    if (!name) return;
    const cats = r.undeclaredParamCategories;
    if (!cats || cats.length === 0) {
      this.undeclaredParams.set(name, null);
      return;
    }
    const existing = this.undeclaredParams.get(name);
    if (existing === null) return;
    if (existing) for (const c of cats) existing.add(c);
    else this.undeclaredParams.set(name, new Set(cats));
  }

  constructor(
    readonly registry: Registry,
    readonly readers: FieldReaders,
    readonly classes: readonly string[],
    readonly calculations: ReadonlyMap<string, NamedCalculationSignature>,
    readonly profile: DisplayProfile,
  ) {}

  /**
   * A column's pinned unit and precision as this profile shows them: a unit
   * from the other system reads in its pair (`ft` is `m` on a metric model),
   * with its decimals moved to match. `{unit}` in the heading names the unit
   * the cells show (`LENGTH ({unit})` prints `LENGTH (FT)` or `LENGTH (M)`).
   */
  private display(col: ScheduleColumnDef, kind: Kind | undefined, heading: string): { readonly unit?: UnitCode; readonly precision?: Precision; readonly heading: string } {
    const pinned = col.unit !== undefined && kind !== undefined ? pinnedForProfile(col.unit, col.precision, kind, this.profile) : undefined;
    const unit = pinned ? pinned.unit : col.unit;
    const precision = pinned ? pinned.precision : col.precision;
    const symbolOf = (u: UnitCode | undefined) => (u === undefined ? "" : (UNITS[u].symbol || "").toUpperCase());
    let text = heading;
    // A heading saved before `{unit}` names the pinned unit itself: `LENGTH (FT)` follows it to `LENGTH (M)`.
    if (col.unit !== undefined && unit !== undefined && unit !== col.unit) {
      const was = symbolOf(col.unit);
      // Restrict legacy substitutions to a terminal unit marker. Embedded
      // abbreviations in custom descriptions and other words stay untouched.
      const suffix = `(${was})`;
      const trimmed = text.trimEnd();
      if (was && (trimmed.endsWith(suffix) || (was.length > 1 && trimmed.endsWith(` ${was}`)))) {
        const bracketed = trimmed.endsWith(suffix);
        const prefix = trimmed.slice(0, -(bracketed ? suffix.length : was.length));
        const next = symbolOf(unit);
        text = prefix + (bracketed ? `(${next})` : next) + text.slice(trimmed.length);
      }
    }
    if (text.includes("{unit}")) {
      const symbol = symbolOf(kind === undefined ? undefined : (unit ?? displayUnit(kind, this.profile)));
      text = (symbol === "" ? text.replace(/\s*\(\{unit\}\)/g, "").replace(/\{unit\}/g, "") : text.replace(/\{unit\}/g, symbol)).trim();
    }
    return { ...(unit === undefined ? {} : { unit }), ...(precision === undefined ? {} : { precision }), heading: text };
  }

  private problem(code: ScheduleProblem["code"], message: string, columnId?: string): void {
    this.problems.push({ code, message, ...(columnId === undefined ? {} : { columnId }) });
  }

  /** A column's display unit must measure what the column holds. */
  private checkUnit(col: ScheduleColumnDef, kind: Kind | undefined): boolean {
    if (col.unit === undefined) return true;
    if (kind && unitAllowed(kind, col.unit)) return true;
    const heading = col.heading ?? col.id;
    this.problem("unit", kind ? `"${heading}" holds ${KINDS[kind].label.toLowerCase()}, which can't be shown in ${col.unit}.` : `"${heading}" isn't a quantity, so it can't have a unit.`, col.id);
    return false;
  }

  /** The class list a relationship reaches (every class for "any"). */
  private targets(rel: RelationshipDef): readonly string[] {
    return rel.to === "any" ? this.registry.listClasses({ includeAbstract: true }).map((c) => c.id) : rel.to;
  }

  schema(classes: readonly string[], depth = 0): FormulaSchema {
    return {
      field: (path) => {
        const r = this.readers.first(classes, path);
        if (!r || r.many) return undefined;
        const type = formulaTypeOf(r.type);
        return type ? { type, label: r.type.label.toLowerCase() } : undefined;
      },
      relationship: (name) => {
        const rel = this.registry.relationship(name);
        if (!rel?.resolve || depth > 2) return undefined;
        return { label: rel.label.toLowerCase(), target: this.schema(this.targets(rel), depth + 1) };
      },
      calculation: (id) => this.calculations.get(id),
    };
  }

  reader(path: string, columnId?: string, parameter = false): PathReader | null {
    const r = parameter ? this.readers.parameter(this.classes, path) : this.readers.first(this.classes, path);
    if (!r) {
      const where = this.classes.length > 0 ? this.classes.map((c) => this.registry.getClass(c)?.label ?? c).join(", ") : "this schedule";
      const near = this.readers.suggest(this.classes, path);
      const hint = near.length === 0 ? " Pick one from the field list, or first store a value under that name on an element it lists." : ` Did you mean ${near.map((p) => `"${p}"`).join(" or ")}?`;
      this.problem("unknown_field", `"${path}" isn't a field of ${where}.${hint}`, columnId);
      return null;
    }
    if (r.coarse) this.coarse = true;
    if (r.deps) this.fieldDeps.push(r.deps);
    if (r.stored) this.stored.set(path, r);
    this.noteUndeclared(r);
    for (const s of r.steps) this.relationships.add(s.id);
    return r;
  }

  compile(expression: string, columnId: string, expect?: FormulaType): CompiledFormula | null {
    const res = formulaEngine.compile(expression, this.schema(this.classes), expect ? { expect } : {});
    if (!res.ok) {
      for (const e of res.errors) {
        const name = expression.slice(e.span.start, e.span.end);
        if (e.code === "unknown_calculation") this.problem("pin", `${name} isn't pinned in this model, so column ${columnId} can't use it. Add it from the library.`, columnId);
        else this.problem("formula", `${e.message} (column ${columnId}, at ${e.span.start + 1})`, columnId);
      }
      return null;
    }
    for (const r of res.formula.dependencies.relationships) this.relationships.add(r.name);
    for (const f of res.formula.dependencies.fields) {
      const r = this.readers.first(this.classes, f);
      if (r?.coarse) this.coarse = true;
      if (r?.deps) this.fieldDeps.push(r.deps);
      if (r?.stored) this.stored.set(f, r);
      if (r) this.noteUndeclared(r);
      for (const s of r?.steps ?? []) this.relationships.add(s.id);
    }
    return res.formula;
  }

  private totalRule(col: ScheduleColumnDef, storage: StorageType, kind: Kind | undefined, relationship: string | undefined, fieldRule?: AggregationRule): AggregationRule | null {
    if (!col.total) return null;
    const counted = relationship ? COUNTED_AT_TARGET[relationship] : undefined;
    if (counted) {
      this.problem("total_refused", counted, col.id);
      return null;
    }
    if (storage !== "quantity" || !kind) {
      this.problem("total_refused", `"${col.heading ?? col.id}" is text, so it can't have a total.`, col.id);
      return null;
    }
    // The field's own rule first (#1291): a value its field says doesn't add (a run's total read on each of its
    // pieces) is refused here as the schedule builder refuses it, never summed once per row.
    if (fieldRule === "none") {
      this.problem("total_refused", `"${col.heading ?? col.id}" values aren't added together, so it can't have a total.`, col.id);
      return null;
    }
    const rule = scheduleAggregation(storage, kind, fieldRule);
    if (rule === "none") {
      this.problem("total_refused", `${KINDS[kind].label} values don't add up, so "${col.heading ?? col.id}" can't have a total.`, col.id);
      return null;
    }
    return rule;
  }

  private highlights(col: ScheduleColumnDef): Highlighter[] {
    const out: Highlighter[] = [];
    for (const h of col.highlights ?? []) {
      const f = this.compile(h.when, col.id, { type: "boolean" });
      if (f) out.push({ formula: f, tone: h.tone, reason: h.reason });
    }
    return out;
  }

  column(col: ScheduleColumnDef): ColumnPlan | null {
    const base = { id: col.id, ...(col.precision === undefined ? {} : { precision: col.precision }), ...(col.width === undefined ? {} : { width: col.width }) };
    if (col.kind === "field" || col.kind === "parameter") {
      const r = this.reader(col.path, col.id, col.kind === "parameter");
      if (!r) return null;
      if (r.many) {
        this.problem("unknown_field", `"${col.path}" can reach many elements; use a sum, count or list column, or an expandable sub-list.`, col.id);
        return null;
      }
      const t = r.type;
      if (!this.checkUnit(col, t.kind)) return null;
      const storage = storageOf(t);
      const fallbackUnit = t.unit && (t.kind === undefined || unitAllowed(t.kind, t.unit)) ? t.unit : undefined;
      // Unpinned field metadata stays in storage units. The grid and paper
      // use the same legacy heading rule to derive the display unit from it.
      const pin = scheduleColumnPin(col, fallbackUnit);
      const shown = this.display(pin && !col.unit ? { ...col, unit: pin } : col, t.kind, col.heading ?? t.label);
      const columnUnit = col.unit === undefined ? fallbackUnit : shown.unit;
      const out: RowSetColumn = {
        ...base,
        ...(col.unit === undefined || shown.precision === undefined ? {} : { precision: shown.precision }),
        heading: shown.heading,
        kind: col.kind,
        valueType: t.valueType,
        ...(t.kind === undefined ? {} : { quantityKind: t.kind }),
        ...(columnUnit ? { unit: columnUnit } : {}),
        ...(t.choices ? { choices: t.choices } : {}),
        writer: t.writer,
        ...(t.lockedReason === undefined ? {} : { lockedReason: t.lockedReason }),
        ...(t.writer === null ? { source: { kind: "field" as const, label: t.label, target: t.sourceRef ?? col.path } } : {}),
      };
      return {
        def: col,
        out,
        storage,
        ...(t.kind === undefined ? {} : { kind: t.kind }),
        path: col.path,
        highlights: this.highlights(col),
        totalRule: this.totalRule(col, storage, t.kind, r.steps[0]?.id, r.aggregation),
        ...(r.sharedBy ? { sharedBy: r.sharedBy } : {}),
      };
    }
    if (col.kind === "formula" || col.kind === "aggregate") {
      const expression = col.kind === "formula" ? col.expression : aggregateExpression(col.fn, col.relationship, col.path);
      if (col.kind === "aggregate") {
        const rel = this.registry.relationship(col.relationship);
        if (!rel?.resolve) {
          this.problem("unknown_relationship", rel ? `"${rel.label}" can't be listed yet: no provider resolves it.` : `There is no relationship "${col.relationship}".`, col.id);
          return null;
        }
      }
      const f = this.compile(expression, col.id);
      if (!f) return null;
      const t = f.type;
      const storage: StorageType = t.type === "quantity" ? "quantity" : t.type === "boolean" ? "boolean" : "text";
      const kind = t.type === "quantity" ? t.kind : undefined;
      if (!this.checkUnit(col, kind)) return null;
      const rel = col.kind === "aggregate" ? this.registry.relationship(col.relationship) : undefined;
      const shown = this.display(col, kind, col.heading ?? (rel ? `${rel.label} ${col.kind === "aggregate" ? col.fn : ""}`.trim().toUpperCase() : col.id.toUpperCase()));
      const out: RowSetColumn = {
        ...base,
        ...(shown.precision === undefined ? {} : { precision: shown.precision }),
        heading: shown.heading,
        kind: col.kind,
        valueType: t.type,
        ...(kind === undefined ? {} : { quantityKind: kind }),
        ...(t.type === "quantity" ? { unit: shown.unit ?? t.unit } : {}),
        writer: null,
        lockedReason: rel ? `Calculated from what it ${rel.label.toLowerCase()}` : `Calculated: ${expression}`,
        source: rel
          ? { kind: "relationship", label: rel.label, target: rel.id }
          : col.kind === "formula" && col.calculation
            ? { kind: "calculation", label: col.calculation, target: col.calculation }
            : { kind: "formula", label: expression, target: expression },
      };
      return { def: col, out, storage, ...(kind === undefined ? {} : { kind }), formula: f, highlights: this.highlights(col), totalRule: this.totalRule(col, storage, kind, col.kind === "aggregate" ? col.relationship : undefined) };
    }
    // expand
    const rel = this.registry.relationship(col.relationship);
    if (!rel?.resolve) {
      this.problem("unknown_relationship", rel ? `"${rel.label}" can't be expanded yet: no provider resolves it.` : `There is no relationship "${col.relationship}".`, col.id);
      return null;
    }
    this.relationships.add(rel.id);
    if (col.total) this.totalRule(col, "text", undefined, rel.id);
    const childColumns: RowSetColumn[] = [];
    for (const p of col.columns) {
      const r = this.readers.first(this.classes, `${rel.id}.${p}`) ?? this.readers.get(null, p);
      if (!r) {
        this.problem("unknown_field", `"${p}" isn't a field of what it ${rel.label.toLowerCase()}.`, col.id);
        continue;
      }
      if (r.coarse) this.coarse = true;
      this.noteUndeclared(r);
      const t = r.type;
      childColumns.push({
        id: p,
        heading: t.label,
        kind: "field",
        valueType: t.valueType,
        ...(t.kind === undefined ? {} : { quantityKind: t.kind }),
        ...(t.unit === undefined ? {} : { unit: t.unit }),
        writer: t.writer,
        ...(t.lockedReason === undefined ? {} : { lockedReason: t.lockedReason }),
      });
    }
    const out: RowSetColumn = { ...base, heading: this.display(col, undefined, col.heading ?? drawingCaps(rel.label)).heading, kind: "expand", valueType: "text", writer: null, lockedReason: `The elements it ${rel.label.toLowerCase()}`, source: { kind: "relationship", label: rel.label, target: rel.id }, childColumns, expandLabel: rel.label };
    return { def: col, out, storage: "text", expand: { relationship: rel, paths: col.columns, columns: childColumns }, highlights: [], totalRule: null };
  }
}

// ---------------------------------------------------------------- helpers

/** Cells already hold canonical SI for their field's kind, which is what a formula operand is. */
function formulaInput(v: CellValue): FormulaCellValue {
  return typeof v === "number" ? (v as Quantity<Kind>) : v;
}

function sameCell(a: CellValue, b: CellValue): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b || (Number.isNaN(a) && Number.isNaN(b));
  return a === b;
}

const TOTAL_WORDS: Readonly<Record<AggregationRule, string>> = { sum: "total", max: "largest value", min: "smallest value", none: "value" };

/** One step of a column total: the first value starts it, then the rule folds each next one in. */
export function foldTotal(rule: AggregationRule, acc: number | null, v: number): number {
  if (acc === null) return v;
  if (rule === "sum") return acc + v;
  if (rule === "max") return Math.max(acc, v);
  if (rule === "min") return Math.min(acc, v);
  return acc;
}

/**
 * Whether an element row's value in a shared column was already folded: the
 * first element of each owner (`FieldDef.sharedBy`) counts, the rest of that
 * owner's elements carry the same value and are skipped. An element with no
 * owner always counts.
 */
function seenOwner(sharedBy: ColumnPlan["sharedBy"], seen: Set<string>, el: BimElement, elements: Elements): boolean {
  if (!sharedBy) return false;
  const owner = sharedBy(el, elements);
  if (owner === null) return false;
  if (seen.has(owner)) return true;
  seen.add(owner);
  return false;
}

/** A combined row's cell for a total column: its member element rows folded by the rule, a shared value once per owner (null when none has a number). */
function aggregateCells(plan: ColumnPlan, rule: AggregationRule, members: readonly Row[], i: number, elements: Elements): number | null {
  let acc: number | null = null;
  const owners = new Set<string>();
  for (const r of members) {
    const v = r.cells[i];
    if (typeof v !== "number" || Number.isNaN(v) || seenOwner(plan.sharedBy, owners, r.el, elements)) continue;
    acc = foldTotal(rule, acc, v);
  }
  return acc;
}

function valueColumnCell(col: ValueColumn, i: number): CellValue {
  if (col.type === "quantity") {
    const v = col.values[i] ?? Number.NaN;
    return Number.isNaN(v) ? null : v;
  }
  if (col.type === "boolean") {
    const v = col.values[i] ?? -1;
    return v === -1 ? null : v === 1;
  }
  return col.values[i] ?? null;
}

function formulaCell(v: FormulaValue): CellValue {
  if (v.type === "empty") return null;
  if (v.type === "quantity") return Number.isFinite(v.value) ? v.value : null;
  return v.value;
}

/** The display profile a schedule prints in (US feet-inches when it names none). */
/** Kinds whose v1 part parameters print in the parameter's own unit (75 kW stays kW, not 75,000 W). */
const PARAMETER_UNIT_KINDS: ReadonlySet<string> = new Set(["power_real", "power_apparent", "power_mechanical", "thermal_power"]);

const headingLabelled = (kind: Kind) => {
  const d = PROFILE_US_FEET_INCHES.kinds[kind];
  return d ? { [kind]: { ...d, label: "heading" as const } } : {};
};

/**
 * How a v1 schedule read as v2 shows numbers, so it prints as v1 did: the
 * built-in v1 quantities bare under headings that name their unit (CFM,
 * VELOCITY (FPM)), lengths in feet and inches to 1/4", and power parameters
 * in their own unit with its symbol (480 V, 75 kW).
 */
/** v1 part parameters (`formatParam`): two decimals at most, whole from 100 up (112.46 kW prints "112 kW"). */
const V1_PARAMETER_PRECISION = Object.freeze({ kind: "decimals" as const, digits: 2, wholeFrom: 100 });

const PROFILE_V1_SCHEDULE: DisplayProfile = Object.freeze({
  ...PROFILE_US_FEET_INCHES,
  id: V1_SCHEDULE_PROFILE_ID,
  name: "As v1 schedules print",
  // v1 printed plain numbers: no thousands separator, decimals only where the value has them (75 kW, 2.5 A).
  thousands: "",
  trimZeros: true,
  precision: V1_PARAMETER_PRECISION,
  kinds: Object.freeze({
    ...Object.fromEntries(
      Object.entries(PROFILE_US_FEET_INCHES.kinds)
        .filter(([kind]) => !PARAMETER_UNIT_KINDS.has(kind))
        .map(([kind, d]) => [kind, kind === "length" ? d : { ...d, precision: kind === "angle" ? { kind: "decimals" as const, digits: 2 } : V1_PARAMETER_PRECISION }]),
    ),
    ...(PROFILE_US_FEET_INCHES.kinds.length ? { length: { ...PROFILE_US_FEET_INCHES.kinds.length, precision: { kind: "fraction" as const, denominator: 4 as const } } } : {}),
    ...headingLabelled("flow_air"),
    ...headingLabelled("velocity"),
    ...headingLabelled("pressure_gradient"),
    ...headingLabelled("count"),
  }),
});

export function scheduleProfile(def: ScheduleDefinitionV2, unitSystem?: "imperial" | "metric"): DisplayProfile {
  const id = def.display.profile;
  if (id === V1_SCHEDULE_PROFILE_ID) return PROFILE_V1_SCHEDULE;
  if (id) {
    const found = BUILTIN_PROFILES.find((p) => p.id === id);
    if (found) return found;
  }
  const own = unitSystem === "metric" ? PROFILE_METRIC_MM : PROFILE_US_FEET_INCHES;
  return id === CAPITALS_SCHEDULE_PROFILE_ID ? { ...own, id } : own;
}

/** A cell as text in the profile's own unit, for filters and for groups no column prints. */
function cellText(cell: CellValue, kind: Kind | undefined, profile: DisplayProfile): string {
  if (cell === null) return "";
  if (typeof cell === "number") return kind ? formatter(kind, profile)(cell) : String(cell);
  if (typeof cell === "boolean") return cell ? "Yes" : "No";
  return cell;
}

function childSignature(set: RowSet | undefined): string {
  if (!set) return "";
  const parts: string[] = [set.rowKeys.join(",")];
  for (const [id, col] of set.values) parts.push(`${id}=${col.type === "text" ? col.values.join("\u0001") : Array.from(col.values).join(",")}`);
  return parts.join("|");
}

// ---------------------------------------------------------------- session

/** The recognition rule a class goes by: its own, or its nearest ancestor's. */
function recognizerOf(registry: Registry, cls: ObjectClass | undefined): ObjectClass["recognize"] {
  let at = cls;
  while (at && !at.recognize && at.parent) at = registry.getClass(at.parent);
  return at?.recognize;
}

class Session implements ScheduleSession {
  private readonly registry: Registry;
  private readonly modelId: string | undefined;
  private readonly explicitPolicy: boolean;
  private policy: PolicyContext | undefined;
  private readonly policyDep: PolicyDependency | undefined;
  private elements: Elements;
  private revision: number;
  private readonly readers: FieldReaders;
  private readonly plans: readonly ColumnPlan[];
  private readonly sortSpecs: readonly { readonly path: string; readonly column: number; readonly reader: PathReader | null; readonly desc: boolean }[];
  private readonly groupReaders: readonly (PathReader | null)[];
  /** How each group's value prints: as the first column of the same path prints it, else in the profile's own unit. */
  private readonly groupTexts: readonly ((v: CellValue) => string)[];
  /** Each column's printed text, the test of whether combined rows agree. */
  private readonly texts: readonly ((v: CellValue) => string)[];
  private readonly filters: readonly { reader: PathReader; passes: CellPredicate }[];
  private inPhase: ReturnType<typeof phaseMembership>;
  private readonly levelReader: PathReader | null;
  private readonly candidateClasses: readonly ObjectClass[];
  /** The candidate classes by id: an element that names one of them (`classId`) belongs even when no rule recognises it. */
  private readonly candidateIds: ReadonlySet<string>;
  private readonly classes: readonly string[];
  private readonly trackedKinds = new Set<string>();
  private readonly wide: { readonly kinds: ReadonlySet<string>; readonly connections: boolean; readonly any: boolean };
  private readonly sourceKinds: { readonly kinds: ReadonlySet<string>; readonly any: boolean };
  private readonly stored: ReadonlyMap<string, PathReader>;
  private readonly undeclaredParams: ReadonlyMap<string, ReadonlySet<string> | null>;
  private readonly listsParts: boolean;
  private readonly profile: DisplayProfile;
  private readonly countColumn: number;

  private readonly rowsByKey = new Map<RowKey, Row>();
  private order: Row[] = [];
  // apply() already revisits each changed ID. Only index reads of other elements.
  // A matching edit can bring an excluded candidate through the filter.
  private readonly excludedReads = new Map<RowKey, readonly string[]>();
  private readonly readersOf = new Map<string, Set<RowKey>>();
  private out: readonly OutRow[] = [];
  private outByKey: ReadonlyMap<RowKey, OutRow> = new Map();
  private desc: readonly boolean[] = [];
  private groups: RowGroup[] = [];
  private totals = new Map<ColumnId, Measure | null>();

  constructor(
    model: ScheduleModel,
    readonly definition: ScheduleDefinitionV2,
    private readonly viewId: string,
    revision: number,
    registry: Registry,
    grid = false,
    private readonly phase?: SchedulePhase,
    policy?: PolicyContext,
  ) {
    this.registry = registry;
    this.modelId = model.modelId;
    this.explicitPolicy = policy !== undefined;
    this.policy = policyForModel(policy ?? modelPolicyFor(model.modelId), model.modelId);
    this.elements = model.elements;
    this.revision = revision;
    this.readers = new FieldReaders(
      registry,
      () => this.elements,
      model.settings?.unitSystem === "metric" ? "metric" : model.settings?.unitSystem === "imperial" ? "imperial" : undefined,
      model.settings?.connectorToleranceMm,
      () => this.policy,
    );
    this.profile = scheduleProfile(definition, model.settings?.unitSystem);

    const problems: ScheduleProblem[] = [];
    const src = definition.source;
    let classes: string[] = [];
    if (src.kind === "classes") {
      for (const c of src.classes) {
        if (!registry.getClass(c)) problems.push({ code: "unknown_class", message: `There is no class "${c}".` });
      }
      classes = src.classes.filter((c) => registry.getClass(c) !== undefined);
      const scope = src.scope;
      if (scope) {
        for (const key of ["systems", "zones", "rooms", "phase", "links"] as const) {
          if (scope[key] !== undefined) problems.push({ code: "unsupported_source", message: `Narrowing a schedule by ${key} isn't available yet; remove it or use a filter.` });
        }
      }
    } else if (src.kind === "related") {
      const rel = registry.relationship(src.relationship);
      if (!rel?.resolve) problems.push({ code: "unknown_relationship", message: rel ? `"${rel.label}" can't be listed yet: no provider resolves it.` : `There is no relationship "${src.relationship}".` });
      else classes = rel.to === "any" ? [] : [...rel.to];
    } else if (src.kind === "catalog" && !CATALOGS[src.catalog]) {
      problems.push({ code: "unsupported_source", message: `There is no catalog "${src.catalog}". Catalogs: ${Object.keys(CATALOGS).join(", ")}.` });
    }

    const seen = new Set<string>();
    for (const c of definition.columns) {
      if (seen.has(c.id)) problems.push({ code: "duplicate_column", message: `Two columns are called "${c.id}".`, columnId: c.id });
      seen.add(c.id);
    }

    const pinned = pinnedCalculations(definition.pins);
    problems.push(...pinned.problems);
    const planner = new Planner(registry, this.readers, classes, pinned.calculations, this.profile);
    const plans: ColumnPlan[] = [];
    for (const c of definition.columns) {
      const p = planner.column(c);
      if (p) plans.push(p);
    }
    let countColumn = plans.findIndex((p) => p.path === "count");
    if (!definition.itemize && definition.showAutoCount !== false && countColumn < 0) {
      const usedIds = new Set(plans.map((p) => p.def.id));
      let countId = "count";
      if (usedIds.has(countId)) {
        countId = "__count";
        for (let n = 2; usedIds.has(countId); n++) countId = `__count_${n}`;
      }
      const count = planner.column({ id: countId, kind: "field", path: "count", heading: "COUNT" });
      if (count) {
        plans.push(count);
        countColumn = plans.length - 1;
      }
    }
    this.countColumn = countColumn;
    const groupPaths = definition.groups.map((g) => g.path);
    const sortSpecs = scheduleSortKeys(groupPaths, definition.sort);
    const parameterPaths = new Set(definition.columns.flatMap((c) => (c.kind === "parameter" ? [c.path] : [])));
    // Reuse typed cells for ordering and group headings. Looking up a parameter as a
    // field can sort by an unrelated relationship, or return no value at all.
    this.sortSpecs = sortSpecs.map(({ path, direction }) => {
      const parameter = parameterPaths.has(path);
      const column = plans.findIndex((p) => p.path === path && (p.def.kind === "parameter") === parameter);
      return { path, column, reader: planner.reader(path, undefined, parameter), desc: direction === "desc" };
    });
    this.groupReaders = this.sortSpecs.slice(0, groupPaths.length).map((s) => s.reader);
    const display = grid && definition.display.profile === V1_SCHEDULE_PROFILE_ID ? PROFILE_US_FEET_INCHES : this.profile;
    this.texts = plans.map((p) => columnText(p.out, p.def, display, grid));
    this.groupTexts = groupPaths.map((path, g) => {
      const kind = this.groupReaders[g]?.type.kind;
      const shown = this.texts[plans.findIndex((p) => p.path === path && p.kind !== undefined)];
      return (v) => (shown && typeof v === "number" ? shown(v) : cellText(v, kind, this.profile));
    });
    const filterReaders = definition.filters.map((f) => planner.reader(f.path, undefined, parameterPaths.has(f.path)));
    this.levelReader = src.kind === "classes" && src.scope?.levels?.length ? planner.reader("level") : null;
    problems.push(...planner.problems);
    for (const f of definition.filters) {
      const why = filterValueProblem(f);
      if (why) problems.push({ code: "filter_value", message: why });
    }
    if (problems.length > 0) throw new ScheduleDefinitionError(problems);
    this.filters = definition.filters.flatMap((filter, i) => {
      const reader = filterReaders[i];
      if (!reader) return [];
      const { kind, unit } = reader.type;
      const passes = compileScheduleFilter(filter, (cell) => cellText(cell, kind, this.profile), unit ? (n) => toSI(n, unit) : null, reader.type.elementReference);
      return [{ reader, passes }];
    });

    this.plans = plans;
    this.classes = classes;
    this.stored = planner.stored;
    this.undeclaredParams = planner.undeclaredParams;

    const kinds = new Set<string>();
    const policyDeps: Array<PolicyDependency | undefined> = [];
    let connections = false;
    for (const id of planner.relationships) {
      const rel = registry.relationship(id);
      if (!rel) continue;
      for (const k of rel.deps.elementKinds ?? []) kinds.add(k);
      if (rel.deps.sources) for (const k of connectorEndsTable().rootKinds) kinds.add(k);
      if (rel.deps.connections) connections = true;
      if (rel.deps.policy !== undefined) policyDeps.push(rel.deps.policy);
    }
    for (const dep of planner.fieldDeps) {
      for (const k of dep.elementKinds ?? []) kinds.add(k);
      for (const k of dep.trackedKinds ?? []) this.trackedKinds.add(k);
      if (dep.connections) connections = true;
      if (dep.policy !== undefined) policyDeps.push(dep.policy);
    }
    if (src.kind === "related") connections = true;
    this.policyDep = mergePolicyDependencies(policyDeps);
    this.wide = { kinds, connections, any: planner.coarse };

    const candidates = new Map<string, ObjectClass>();
    if (src.kind === "classes") {
      for (const c of classes) {
        for (const d of src.includeSubclasses ? registry.descendants(c) : [c]) {
          const cls = registry.getClass(d);
          if (cls && !candidates.has(d)) candidates.set(d, cls);
        }
      }
    }
    this.inPhase = phaseMembership(model, this.phaseOf(this.elements));
    this.candidateClasses = [...candidates.values()];
    this.candidateIds = new Set(candidates.keys());
    // The kinds rows come from: each candidate class's recognised kinds (a part category reads parts); a class
    // recognised by no kind, a relationship or a catalog source can reach any record.
    // Individually tracked records must also be present in the caller's read slice.
    const rowKinds = new Set<string>();
    let anyRow = src.kind !== "classes";
    if (src.kind === "catalog") {
      anyRow = false;
      rowKinds.add("part_type");
    }
    for (const candidate of this.candidateClasses) {
      // A class with no rule of its own (a subclass assigned by type) lists elements its nearest ancestor recognises.
      const rule = recognizerOf(registry, candidate);
      if (!rule) {
        anyRow = true;
        continue;
      }
      const kinds = rule.elementKinds ?? [];
      for (const k of kinds) rowKinds.add(k);
      if (rule.partCategories?.length) rowKinds.add("part");
      // Only conditions, no kind or category: any element can match (recognition.ts `anyKind`).
      if (kinds.length === 0 && !rule.partCategories?.length && (rule.where?.length ?? 0) > 0) anyRow = true;
    }
    this.listsParts = src.kind === "classes" && (anyRow || rowKinds.has("part"));
    if (this.listsParts) rowKinds.add("part_type");
    for (const kind of this.trackedKinds) rowKinds.add(kind);
    this.sourceKinds = { kinds: rowKinds, any: anyRow };
    this.buildAll();
  }

  reads(): ScheduleReads {
    const kinds = new Set<string>([...this.sourceKinds.kinds, ...this.wide.kinds]);
    if (this.inPhase) kinds.add("organization");
    return {
      kinds: [...kinds].sort(),
      connections: this.wide.connections,
      whole: this.wide.any || this.sourceKinds.any,
      ...(this.policyDep !== undefined ? { policy: this.policyDep } : {}),
    };
  }

  // ------------------------------------------------------------ membership

  private phaseOf(elements: Elements): SchedulePhase | undefined {
    const view = elements[this.viewId];
    return this.phase ?? (view?.kind === "view" && view.viewType === "schedule" ? view.props : undefined);
  }

  private classFor(el: BimElement, elements: Elements = this.elements): string | null | undefined {
    if ((el.kind === "part" || el.kind === "part_type") && !isLiveElement(el)) return undefined;
    if (this.definition.source.kind === "catalog") return el.kind === "part_type" ? null : undefined;
    if (this.definition.source.kind !== "classes") return null;
    for (const cls of this.candidateClasses) if (recognizes(cls, el, elements)) return cls.id;
    // A class with no recognition rule (a pack's struct.beam_precast) is reached only by naming it; the source list already found it that way.
    const named = (el as { readonly classId?: unknown }).classId;
    if (typeof named !== "string" || !this.candidateIds.has(named)) return undefined;
    // A type that names a class of things in the model isn't one of them. Only a class nothing recognises can be one of types.
    return el.kind === "element_type" && recognizerOf(this.registry, this.registry.getClass(named)) ? undefined : named;
  }

  private sourceElements(): BimElement[] {
    const src = this.definition.source;
    if (src.kind === "classes") {
      const index = buildClassIndex(this.registry, { elements: this.elements });
      const seen = new Set<string>();
      const out: BimElement[] = [];
      for (const c of src.classes) {
        for (const el of index.elementsOf(c, { includeSubclasses: src.includeSubclasses })) {
          if (seen.has(el.id)) continue;
          seen.add(el.id);
          out.push(el);
        }
      }
      return out;
    }
    if (src.kind === "related") {
      const from = this.elements[src.from];
      const rel = this.registry.relationship(src.relationship);
      if (!from || !rel) return [];
      let at: BimElement[] = [from];
      const all: BimElement[] = [];
      const seen = new Set<string>();
      for (let d = 0; d < Math.max(1, src.depth ?? 1); d++) {
        at = resolveStep(rel, at, this.elements, []);
        for (const el of at) if (!seen.has(el.id)) (seen.add(el.id), all.push(el));
      }
      return all;
    }
    if (src.kind === "catalog") return CATALOGS[src.catalog]?.(this.elements) ?? [];
    return [];
  }

  // ------------------------------------------------------------ reading a row

  /** Per row class, per path: the reader a cell uses (null: reads empty). Resolved once, not per cell. */
  private readonly cellReaders = new Map<string | null, Map<string, PathReader | null>>();

  private columnReader(path: string, parameter: boolean): PathReader | null {
    return parameter ? this.readers.parameter(this.classes, path) : this.readers.first(this.classes, path);
  }

  /** The reader for one row's class. A stored value is typed over the whole schedule, so its rows share the column's reader. */
  private rowReader(classId: string | null, path: string, parameter: boolean, column: PathReader | null): PathReader | null {
    return this.readers.get(classId, path) ?? (column?.stored ? column : parameter ? this.readers.parameter(classId ? [classId] : this.classes, path) : null);
  }

  private cellReader(classId: string | null, path: string, parameter = false): PathReader | null {
    let byPath = this.cellReaders.get(classId);
    if (!byPath) this.cellReaders.set(classId, (byPath = new Map<string, PathReader | null>()));
    const cacheKey = parameter ? `${path}\u0001p` : path;
    const known = byPath.get(cacheKey);
    if (known !== undefined) return known;
    const column = this.columnReader(path, parameter);
    let reader = this.rowReader(classId, path, parameter, column);
    // A class whose same-named field means something else reads empty, never a mistyped value.
    if (reader && column && column !== reader && (storageOf(column.type) !== storageOf(reader.type) || column.type.kind !== reader.type.kind)) reader = null;
    byPath.set(cacheKey, reader);
    return reader;
  }

  private readCell(row: { el: BimElement; classId: string | null }, path: string, reads: string[], parameter = false): CellValue {
    const reader = this.cellReader(row.classId, path, parameter);
    return reader ? reader.read(row.el, this.elements, reads) : null;
  }

  private rowValues(el: BimElement, classId: string | null, reads: string[]): RowValues {
    return {
      field: (path) => formulaInput(this.readCell({ el, classId }, path, reads)),
      related: (name) => {
        const rel = this.registry.relationship(name);
        if (!rel) return [];
        return resolveStep(rel, [el], this.elements, reads).map((target) => this.targetValues(target, classId, name, reads));
      },
    };
  }

  private targetValues(target: BimElement, ownerClass: string | null, rel: string, reads: string[]): RowValues {
    return {
      field: (path) => {
        const r = this.readers.get(ownerClass, `${rel}.${path}`);
        if (r && r.steps.length === 1) return formulaInput(r.readAt(target, this.elements, reads));
        return formulaInput(this.readers.get(null, path)?.readAt(target, this.elements, reads) ?? null);
      },
      related: () => [],
    };
  }

  private passes(row: { el: BimElement; classId: string | null }, reads: string[]): boolean {
    if (this.inPhase && !this.inPhase(row.el)) return false;
    if (this.levelReader) {
      const wanted = this.definition.source.kind === "classes" ? (this.definition.source.scope?.levels ?? []).map((l) => l.trim().toLowerCase()) : [];
      const level = this.levelReader.read(row.el, this.elements, reads);
      if (!wanted.includes(String(level ?? "").trim().toLowerCase())) return false;
    }
    for (const filter of this.filters) {
      if (!filter.passes(filter.reader.read(row.el, this.elements, reads))) {
        // A kind-wide edit can admit this candidate even when the field read no individual IDs.
        // Retain just the key for apply(). readRow replaces this with any tracked reads.
        if (filter.reader.deps?.elementKinds?.length) this.excludedReads.set(row.el.id, EMPTY_READS);
        return false;
      }
    }
    return true;
  }

  /** Read one row (without formula columns, which are evaluated per batch). Null: it doesn't belong. */
  private readRow(el: BimElement, classId: string | null): Row | null {
    // Class membership itself reads the type, even for a constant column or a rejected filter.
    const reads: string[] = el.kind === "part" ? [el.typeId] : [];
    const at = { el, classId };
    if (!this.passes(at, reads)) {
      if ((el.kind === "part" || this.trackedKinds.size) && reads.some((id) => id !== el.id)) {
        const deps = [...new Set(reads)];
        this.excludedReads.set(el.id, deps);
        this.indexReads(el.id, deps);
      }
      return null;
    }
    const cells: CellValue[] = new Array<CellValue>(this.plans.length).fill(null);
    let children: Map<ColumnId, RowSet> | undefined;
    for (let i = 0; i < this.plans.length; i++) {
      const plan = this.plans[i];
      if (!plan) continue;
      if (plan.path) {
        cells[i] = this.readCell(at, plan.path, reads, plan.def.kind === "parameter");
      } else if (plan.expand) {
        children ??= new Map();
        children.set(plan.def.id, this.childRows(el, classId, plan, reads));
      }
    }
    const sortKeys = this.sortSpecs.map((s) => {
      if (s.reader?.sortBy) return s.reader.sortBy(el, this.elements);
      const v = s.column >= 0 ? cells[s.column] ?? null : s.reader ? this.readCell(at, s.path, reads) : null;
      return typeof v === "number" ? v : v === null ? null : typeof v === "boolean" ? (v ? "Yes" : "No") : v;
    });
    const groupKeys = this.groupReaders.map((r, g) => {
      if (!r) return "";
      const column = this.sortSpecs[g]?.column ?? -1;
      return this.groupTexts[g]?.(column >= 0 ? cells[column] ?? null : r.read(el, this.elements, reads)) ?? "";
    });
    const slot = elementOrder(this.elements).get(el.id) ?? Number.MAX_SAFE_INTEGER;
    return { key: el.id, el, elementId: el.id, elementIds: [el.id], classId, cells, varying: EMPTY_VARYING, reads: [...new Set(reads)], children: children ?? EMPTY_CHILDREN, highlights: new Map(), sortKeys, groupKeys, slot };
  }

  private childRows(el: BimElement, classId: string | null, plan: ColumnPlan, reads: string[]): RowSet {
    const expand = plan.expand;
    if (!expand) throw new Error("not an expand column");
    const targets = resolveStep(expand.relationship, [el], this.elements, reads);
    const values = new Map<ColumnId, ColumnValues>();
    expand.columns.forEach((col, j) => {
      const path = expand.paths[j] ?? col.id;
      const cells = targets.map((t) => {
        const r = this.readers.get(classId, `${expand.relationship.id}.${path}`);
        if (r && r.steps.length === 1) return r.readAt(t, this.elements, reads);
        return this.readers.get(null, path)?.readAt(t, this.elements, reads) ?? null;
      });
      values.set(col.id, toColumnValues(col.valueType === "quantity" ? "quantity" : col.valueType === "boolean" ? "boolean" : "text", col.quantityKind, cells));
    });
    return { viewId: this.viewId, revision: this.revision, columns: expand.columns, rowCount: targets.length, rowKeys: targets.map((t) => t.id), elementIds: targets.map((t) => t.id), values, children: new Map() };
  }

  /**
   * Sub-lists are sets of related elements. Merge each relationship separately,
   * in displayed parent order and then child order. Use the existing child cells
   * so each parent's dependency tracking and field resolution remain intact.
   */
  private combinedChildren(first: Row, rows: readonly Row[]): ReadonlyMap<ColumnId, RowSet> {
    if (rows.length === 1 || !first.children.size) return first.children;
    const children = new Map<ColumnId, RowSet>();
    for (const [columnId, template] of first.children) {
      const targets = new Map<string, { set: RowSet; index: number }>();
      for (const row of rows) {
        const set = row.children.get(columnId);
        if (!set) continue;
        set.elementIds.forEach((id, index) => {
          if (!targets.has(id)) targets.set(id, { set, index });
        });
      }
      const ids = [...targets.keys()];
      const sources = [...targets.values()];
      const values = new Map<ColumnId, ColumnValues>();
      for (const [id, column] of template.values) {
        values.set(id, rebuildColumn(column, sources.map(({ set, index }) => cellAt(set.values.get(id), index))));
      }
      children.set(columnId, { ...template, revision: this.revision, rowCount: ids.length, elementIds: ids, rowKeys: ids, values });
    }
    return children;
  }

  /** Formula columns and highlights for these rows: columnar on a full build, per row on a patch. */
  private evaluate(rows: readonly Row[], columnar: boolean): void {
    if (rows.length === 0) return;
    const formulaPlans = this.plans.map((p, i) => [p, i] as const).filter(([p]) => p.formula !== undefined || p.highlights.length > 0);
    if (formulaPlans.length === 0) return;
    const extraReads = rows.map(() => [] as string[]);
    const values = rows.map((r, k) => this.rowValues(r.el, r.classId, extraReads[k] ?? []));
    for (const [plan, i] of formulaPlans) {
      const f = plan.formula;
      if (f) {
        if (columnar) {
          const col = formulaEngine.evaluateColumn(f, inputsFromRows(f, values));
          rows.forEach((r, k) => (r.cells[i] = valueColumnCell(col, k)));
        } else {
          rows.forEach((r, k) => {
            const v = values[k];
            r.cells[i] = v ? formulaCell(formulaEngine.evaluateRow(f, v)) : null;
          });
        }
      }
      for (const h of plan.highlights) {
        rows.forEach((r, k) => {
          const v = values[k];
          if (!v || r.highlights.has(plan.def.id)) return;
          const res = formulaEngine.evaluateRow(h.formula, v);
          if (res.type === "boolean" && res.value) r.highlights.set(plan.def.id, { tone: h.tone, reason: h.reason });
        });
      }
    }
    rows.forEach((r, k) => {
      const more = extraReads[k];
      if (more && more.length > 0) (r as { reads: readonly string[] }).reads = [...new Set([...r.reads, ...more])];
    });
  }

  // ------------------------------------------------------------ index bookkeeping

  private index(row: Row): void {
    this.rowsByKey.set(row.key, row);
    this.indexReads(row.key, row.reads);
  }

  private indexReads(key: RowKey, reads: readonly string[]): void {
    for (const id of reads) {
      if (id === key) continue;
      let set = this.readersOf.get(id);
      if (!set) this.readersOf.set(id, (set = new Set()));
      set.add(key);
    }
  }

  private unindexReads(key: RowKey, reads: readonly string[]): void {
    for (const id of reads) {
      if (id === key) continue;
      const set = this.readersOf.get(id);
      if (!set) continue;
      set.delete(key);
      if (set.size === 0) this.readersOf.delete(id);
    }
  }

  private compare = (a: Row, b: Row): number =>
    compareScheduleRows(a, b, this.desc) || a.slot - b.slot || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

  // A part without a type can be absent from the class index entirely. Keep
  // its membership read in the same index as filtered rows, so retyping or
  // removing the part also clears the dependency through unindexReads.
  private watchMissingType(el: BimElement): void {
    if (el.kind !== "part" || !isLiveElement(el)) return;
    const type = livePartType(this.elements, el);
    if (type && typeof type.definition === "object" && type.definition !== null) return;
    const reads = [el.typeId];
    this.excludedReads.set(el.id, reads);
    this.indexReads(el.id, reads);
  }

  private buildAll(): void {
    this.desc = this.sortSpecs.map((s) => s.desc);
    const rows: Row[] = [];
    for (const el of this.sourceElements()) {
      const classId = this.classFor(el);
      if (classId === undefined) continue;
      const row = this.readRow(el, classId);
      if (row) rows.push(row);
    }
    this.evaluate(rows, true);
    for (const r of rows) this.index(r);
    if (this.listsParts) {
      for (const part of elementsOfKind(this.elements, "part")) {
        if (!this.rowsByKey.has(part.id) && !this.excludedReads.has(part.id)) this.watchMissingType(part);
      }
    }
    this.order = rows.sort(this.compare);
    this.recombine();
  }

  // ------------------------------------------------------------ output rows, groups, totals

  /**
   * Element rows to printed rows (combining when itemize is off), then groups and totals.
   *
   * On a combined row (itemize off, grouped or not) a column with a total
   * (`total: true` and a kind that adds, see `totalRule`) shows the aggregate
   * of its member element rows by that rule, as Revit's "Calculate totals"
   * does on a non-itemized row; it never reads `<varies>`. Every other column
   * shows the members' shared value, or `<varies>` when they print differently:
   * lengths a rounding error apart are one length on the sheet.
   */
  private recombine(): void {
    if (this.definition.itemize) {
      // One printed row per element row: the order and the row index are the output.
      this.out = this.order;
      this.outByKey = this.rowsByKey;
    } else if (this.definition.groups.length > 0) {
      const byGroup = new Map<string, { first: Row; rows: Row[]; ids: string[] }>();
      for (const r of this.order) {
        const groupKey = modelGroupKey(r.groupKeys);
        const g = byGroup.get(groupKey);
        if (g) {
          g.rows.push(r);
          g.ids.push(r.el.id);
        } else {
          byGroup.set(groupKey, { first: r, rows: [r], ids: [r.el.id] });
        }
      }
      this.out = [...byGroup.entries()].map(([groupKey, g]) => {
        const cells: CellValue[] = new Array<CellValue>(this.plans.length).fill(null);
        const varying = new Set<ColumnId>();
        for (let i = 0; i < this.plans.length; i++) {
          const plan = this.plans[i];
          if (!plan) continue;
          if (i === this.countColumn) {
            cells[i] = g.rows.length;
            continue;
          }
          if (plan.expand) continue;
          if (plan.totalRule && plan.kind) {
            cells[i] = aggregateCells(plan, plan.totalRule, g.rows, i, this.elements);
            continue;
          }
          const firstVal = g.first.cells[i] ?? null;
          const text = this.texts[i];
          let firstText: string | undefined;
          const uniform = g.rows.every((r) => {
            const v = r.cells[i] ?? null;
            if (sameCell(v, firstVal)) return true;
            // Text is made only for a stored difference, once for the first row.
            return text !== undefined && text(v) === (firstText ??= text(firstVal));
          });
          if (uniform) cells[i] = firstVal;
          else varying.add(plan.def.id);
        }
        const highlights = new Map<ColumnId, RowHighlight>();
        for (const r of g.rows) {
          for (const [col, h] of r.highlights) {
            const cur = highlights.get(col);
            if (!cur || (cur.tone !== "danger" && h.tone === "danger")) highlights.set(col, h);
          }
        }
        return {
          key: `grouped:${groupKey}`,
          elementId: g.first.el.id,
          elementIds: g.ids,
          cells,
          varying: varying.size > 0 ? varying : EMPTY_VARYING,
          children: this.combinedChildren(g.first, g.rows),
          highlights,
          groupKeys: g.first.groupKeys,
        };
      });
      this.outByKey = new Map(this.out.map((r) => [r.key, r]));
    } else {
      // Rows combine when every element's own shown text matches; a total column then shows the members' aggregate.
      const byShown = new Map<string, { first: Row; rows: Row[]; ids: string[] }>();
      for (const r of this.order) {
        const shown = this.texts.map((text, i) => (i === this.countColumn ? "" : text(r.cells[i] ?? null))).join("\u0001");
        const g = byShown.get(shown);
        if (g) {
          g.rows.push(r);
          g.ids.push(r.el.id);
        } else byShown.set(shown, { first: r, rows: [r], ids: [r.el.id] });
      }
      this.out = [...byShown.values()].map((g) => {
        const cells = [...g.first.cells];
        if (g.rows.length > 1) {
          this.plans.forEach((p, i) => {
            if (i !== this.countColumn && !p.expand && p.totalRule && p.kind) cells[i] = aggregateCells(p, p.totalRule, g.rows, i, this.elements);
          });
        }
        if (this.countColumn >= 0) cells[this.countColumn] = g.ids.length;
        return { key: `combined:${g.ids[0]}`, elementId: g.first.el.id, elementIds: g.ids, cells, varying: EMPTY_VARYING, children: this.combinedChildren(g.first, g.rows), highlights: g.first.highlights, groupKeys: g.first.groupKeys };
      });
      this.outByKey = new Map(this.out.map((r) => [r.key, r]));
    }
    this.groups = this.computeGroups();
    this.totals = this.definition.grandTotals ? this.computeTotals(0, this.out.length) : new Map<ColumnId, Measure | null>();
  }

  private computeTotals(start: number, count: number): Map<ColumnId, Measure | null> {
    const out = new Map<ColumnId, Measure | null>();
    this.plans.forEach((p, i) => {
      if (!p.totalRule || !p.kind) return;
      const rule = p.totalRule;
      let acc: number | null = null;
      // A shared value (one stack's total on each of its pieces) counts once per owner across the whole span (#1291).
      const owners = new Set<string>();
      const accumulate = (v: number, el: BimElement | undefined): void => {
        if (el && i !== this.countColumn && seenOwner(p.sharedBy, owners, el, this.elements)) return;
        acc = foldTotal(rule, acc, v);
      };
      for (let k = start; k < start + count; k++) {
        const row = this.out[k];
        if (!row) continue;
        if (this.definition.itemize || i === this.countColumn) {
          const v = row.cells[i];
          if (typeof v === "number") accumulate(v, this.definition.itemize ? this.rowsByKey.get(row.key)?.el : undefined);
        } else {
          for (const elId of row.elementIds) {
            const member = this.rowsByKey.get(elId);
            const v = member?.cells[i];
            if (typeof v === "number") accumulate(v, member?.el);
          }
        }
      }
      out.set(p.def.id, acc === null ? null : { kind: p.kind, value: acc });
    });
    return out;
  }

  private computeGroups(): RowGroup[] {
    const defs = this.definition.groups;
    if (defs.length === 0) return [];
    const out: RowGroup[] = [];
    for (let depth = 0; depth < defs.length; depth++) {
      const g = defs[depth];
      if (!g) continue;
      let start = 0;
      const reader = this.groupReaders[depth];
      const heading = reader?.type.label ?? g.path.toUpperCase();
      const labelOf = (value: string | undefined) => (reader?.groupHeading ? value || reader.groupHeading.none : `${heading}: ${value || "(none)"}`);
      for (let k = 1; k <= this.out.length; k++) {
        const prev = this.out[k - 1];
        const at = this.out[k];
        const same = at !== undefined && prev !== undefined && sameGroupThrough(at.groupKeys, prev.groupKeys, depth);
        if (same) continue;
        const first = this.out[start];
        if (first) {
          const totals = g.totals ? Object.fromEntries(this.computeTotals(start, k - start)) : undefined;
          out.push({ key: modelGroupKey(first.groupKeys, depth), depth, label: labelOf(first.groupKeys[depth]), start, count: k - start, ...(totals ? { totals } : {}) });
        }
        start = k;
      }
    }
    return out.sort((a, b) => a.start - b.start || a.depth - b.depth);
  }

  // ------------------------------------------------------------ public

  rawDifferences(key: RowKey): ReadonlySet<ColumnId> {
    const row = this.outByKey.get(key);
    if (!row || row.elementIds.length < 2) return EMPTY_VARYING;
    const differences = new Set<ColumnId>();
    this.plans.forEach((p, i) => {
      if (i === this.countColumn || p.expand || (p.totalRule && p.kind) || row.varying.has(p.def.id)) return;
      const value = row.cells[i] ?? null;
      if (row.elementIds.some((id) => !sameCell(this.rowsByKey.get(id)?.cells[i] ?? null, value))) differences.add(p.def.id);
    });
    return differences;
  }

  rows(): RowSet {
    return this.slice(this.out, null);
  }

  window(offset: number, count: number): RowSet {
    const start = Math.max(0, Math.min(Math.floor(offset), this.out.length));
    const end = Math.max(start, Math.min(this.out.length, start + Math.max(0, Math.floor(count))));
    return this.slice(this.out.slice(start, end), { offset: start, totalRows: this.out.length });
  }

  private slice(out: readonly OutRow[], window: RowSet["window"] | null): RowSet {
    const values = new Map<ColumnId, ColumnValues>();
    this.plans.forEach((p, i) => {
      if (p.expand) return;
      values.set(p.def.id, toColumnValues(p.storage, p.kind, out.map((r) => r.cells[i] ?? null)));
    });
    const children = new Map<ColumnId, Map<RowKey, RowSet>>();
    const highlights = new Map<ColumnId, Map<RowKey, RowHighlight>>();
    const varying = new Map<ColumnId, Set<RowKey>>();
    for (const r of out) {
      for (const [col, set] of r.children) {
        let m = children.get(col);
        if (!m) children.set(col, (m = new Map<RowKey, RowSet>()));
        m.set(r.key, set);
      }
      for (const [col, h] of r.highlights) {
        let m = highlights.get(col);
        if (!m) highlights.set(col, (m = new Map<RowKey, RowHighlight>()));
        m.set(r.key, h);
      }
      for (const col of r.varying) {
        let set = varying.get(col);
        if (!set) varying.set(col, (set = new Set()));
        set.add(r.key);
      }
    }
    return {
      viewId: this.viewId,
      revision: this.revision,
      columns: this.plans.map((p) => p.out),
      rowCount: out.length,
      rowKeys: out.map((r) => r.key),
      elementIds: out.map((r) => r.elementId),
      values,
      children,
      ...(highlights.size > 0 ? { highlights } : {}),
      ...(this.definition.grandTotals ? { totals: new Map(this.totals) } : {}),
      ...(this.definition.groups.length > 0 ? { groups: this.groups } : {}),
      ...(this.definition.itemize ? {} : { rowElementIds: out.map((r) => r.elementIds) }),
      ...(varying.size > 0 ? { varying } : {}),
      ...(window ? { window } : {}),
    };
  }

  needsReopen(change: ScheduleChange): boolean {
    if (!this.stored.size && !this.undeclaredParams.size) return false;
    const { elements } = change.model;
    return change.changedIds.some((id) => {
      const el = elements[id];
      // A row patch cannot turn the placeholder text column into a quantity
      // or change its writer when a missing declaration becomes available.
      if (this.undeclaredParams.size && el?.kind === "part_type" && isLiveElement(el)) {
        const def = el.definition;
        if (typeof def === "object" && def !== null) {
          const category = typeof def.category === "string" ? def.category : undefined;
          const declared = (p: { name: string }) => {
            const allowed = this.undeclaredParams.get(p.name);
            return allowed !== undefined && (allowed === null || (category !== undefined && allowed.has(category)));
          };
          if (
            (Array.isArray(def.typeParams) && def.typeParams.some(declared)) ||
            (Array.isArray(def.instanceParams) && def.instanceParams.some(declared))
          ) return true;
        }
      }
      if (!this.stored.size || !el || (el.kind !== "element_type" && this.classFor(el, elements) === undefined)) return false;
      for (const [path, reader] of this.stored) if (!storedValueFits(reader, path, el, elements)) return true;
      return false;
    });
  }

  apply(change: ScheduleChange): RowPatch {
    const fromRevision = this.revision;
    const previous = this.elements;
    const previousPolicy = this.policy;
    const nextPolicy = "policy" in change
      ? policyForModel(change.policy, this.modelId)
      : this.explicitPolicy
        ? previousPolicy
        : policyForModel(modelPolicyFor(this.modelId), this.modelId);
    const policyChanged = policyDependencyChanged(this.policyDep, previousPolicy, nextPolicy);
    this.policy = nextPolicy;
    this.elements = change.model.elements;
    this.revision = change.revision;
    const removed = new Set(change.removedIds ?? []);
    const touched = new Set<string>([...change.changedIds, ...removed]);

    // Which rows to re-read.
    let all = policyChanged || (this.wide.any && touched.size > 0);
    if (!all && this.wide.connections && ((change.connectionEndpoints?.length ?? 0) > 0 || removed.size > 0)) all = true;
    if (!all && (this.wide.connections || this.wide.kinds.size > 0)) {
      for (const id of change.changedIds) {
        const kind = this.elements[id]?.kind;
        if (kind && (this.wide.kinds.has(kind) || (this.wide.connections && NETWORK_KINDS.has(kind)))) {
          all = true;
          break;
        }
      }
      if (!all && this.wide.kinds.size > 0) {
        for (const id of removed) {
          const kind = previous[id]?.kind;
          if (!kind || !this.trackedKinds.has(kind) || this.wide.kinds.has(kind)) {
            all = true;
            break;
          }
        }
      }
    }
    if (!all && this.definition.source.kind === "related" && touched.size > 0) all = true;

    const recheck = new Set<string>();
    if (all) {
      for (const key of this.rowsByKey.keys()) recheck.add(key);
      for (const key of this.excludedReads.keys()) recheck.add(key);
    }
    for (const id of touched) {
      for (const key of this.readersOf.get(id) ?? []) recheck.add(key);
      recheck.add(id);
    }
    // A view switch, phase reorder or filter edit can admit elements that
    // had no row before. Revisit the indexed candidates, not just current rows.
    const before = this.phaseOf(previous), after = this.phaseOf(this.elements);
    let phaseChanged = before?.phaseId !== after?.phaseId || before?.phaseFilterId !== after?.phaseFilterId;
    if (this.inPhase && !phaseChanged) {
      for (const id of touched) {
        const el = this.elements[id] ?? previous[id];
        if (el?.kind === "organization" && (el.entry.type === "phase" || el.entry.type === "phase_filter" || el.entry.type === "settings")) {
          phaseChanged = true;
          break;
        }
      }
    }
    if (phaseChanged) {
      this.inPhase = phaseMembership(change.model, after);
      for (const key of this.rowsByKey.keys()) recheck.add(key);
    }
    // A filter with a kind-wide dependency can admit an excluded candidate on
    // the first related record. At that point there was no individual id to track.
    if (phaseChanged || (all && this.filters.length > 0) || this.definition.source.kind === "related") {
      for (const el of this.sourceElements()) recheck.add(el.id);
    }

    const prevOrderKeys = this.definition.itemize ? null : this.out.map((r) => r.key);
    const itemize = this.definition.itemize;
    const prevOut = itemize ? null : this.outByKey;
    const prevGroups = this.groups;
    const prevTotals = this.totals;

    const relatedMembers = this.definition.source.kind === "related" ? new Set(this.sourceElements().map((e) => e.id)) : null;
    const fresh: Row[] = [];
    let membershipChanged = false;
    let orderChanged = false;
    const leaving: Row[] = [];
    for (const key of recheck) {
      const old = this.rowsByKey.get(key);
      const previousReads = old?.reads ?? this.excludedReads.get(key);
      if (previousReads) {
        this.unindexReads(key, previousReads);
        if (old) this.rowsByKey.delete(key);
        else this.excludedReads.delete(key);
      }
      const el = removed.has(key) ? undefined : this.elements[key];
      let row: Row | null = null;
      if (el && (!relatedMembers || relatedMembers.has(el.id))) {
        const classId = this.classFor(el);
        if (classId !== undefined) row = this.readRow(el, classId);
        else if (this.listsParts) this.watchMissingType(el);
      }
      if (old) {
        leaving.push(old);
        if (!row) membershipChanged = true;
      } else if (row) membershipChanged = true;
      if (row) {
        if (old && !sameScheduleOrder(old, row)) orderChanged = true;
        fresh.push(row);
      }
    }
    this.evaluate(fresh, false);
    for (const r of fresh) this.index(r);

    const oldByKey = new Map(leaving.map((r) => [r.key, r]));
    // Rows that kept their place (same sort keys) are swapped in where they stand.
    const placed = new Set<RowKey>();
    for (const r of fresh) {
      const old = oldByKey.get(r.key);
      if (!old || !sameScheduleOrder(old, r)) continue;
      const at = this.indexInOrder(old);
      if (at < 0) continue;
      this.order[at] = r;
      placed.add(r.key);
    }
    const moving = fresh.filter((r) => !placed.has(r.key));
    const gone = leaving.filter((r) => !placed.has(r.key));
    if (gone.length > 0 || moving.length > 0) {
      const leavingKeys = new Set(gone.map((r) => r.key));
      const keep = leavingKeys.size > 0 ? this.order.filter((r) => !leavingKeys.has(r.key)) : this.order;
      if (moving.length > keep.length / 4) {
        this.order = [...keep, ...moving].sort(this.compare);
      } else {
        for (const r of moving) {
          let lo = 0;
          let hi = keep.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            const m = keep[mid];
            if (m && this.compare(m, r) <= 0) lo = mid + 1;
            else hi = mid;
          }
          keep.splice(lo, 0, r);
        }
        this.order = keep;
      }
    }
    // An itemized list already shares the updated row array and index.
    // Keep its totals when an in-place edit changed no contribution. Shared
    // ownership can change independently of the cell, so recalculate those.
    const inPlaceList = itemize && this.definition.groups.length === 0 && !gone.length && !moving.length;
    const totalsChanged = inPlaceList && this.definition.grandTotals && this.plans.some((plan, i) => {
      if (!plan.totalRule) return false;
      if (plan.sharedBy) return true;
      return fresh.some((row) => !Object.is(oldByKey.get(row.key)?.cells[i], row.cells[i]));
    });
    if (!inPlaceList || totalsChanged) this.recombine();

    // The patch.
    const upserts: RowUpsert[] = [];
    const removes: RowKey[] = [];
    if (itemize || !prevOut) {
      for (const now of fresh) {
        const before = oldByKey.get(now.key);
        if (before && this.sameOut(before, now)) continue;
        upserts.push(this.upsertOf(now));
      }
      for (const old of leaving) if (!this.rowsByKey.has(old.key)) removes.push(old.key);
    } else {
      for (const now of this.out) {
        const before = prevOut.get(now.key);
        if (before && this.sameOut(before, now)) continue;
        upserts.push(this.upsertOf(now));
      }
      for (const key of prevOut.keys()) if (!this.outByKey.has(key)) removes.push(key);
    }
    if (!this.definition.itemize && prevOrderKeys) {
      const nowKeys = this.out.map((r) => r.key);
      if (nowKeys.length !== prevOrderKeys.length || nowKeys.some((k, i) => k !== prevOrderKeys[i])) orderChanged = true;
    }
    const totals = this.definition.grandTotals && !sameTotals(prevTotals, this.totals) ? Object.fromEntries(this.totals) : undefined;
    const groups = JSON.stringify(prevGroups) !== JSON.stringify(this.groups) ? this.groups : undefined;
    return {
      viewId: this.viewId,
      fromRevision,
      toRevision: this.revision,
      upserts,
      removes,
      ...(membershipChanged || orderChanged || removes.length > 0 ? { order: this.out.map((r) => r.key) } : {}),
      ...(totals ? { totals } : {}),
      ...(groups ? { groups } : {}),
    };
  }

  /** Where a row stands in the order (binary search on the sort keys, slot and key), -1 if absent. */
  private indexInOrder(row: Row): number {
    let lo = 0;
    let hi = this.order.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const m = this.order[mid];
      if (!m) return -1;
      const c = this.compare(m, row);
      if (c === 0) return m.key === row.key ? mid : -1;
      if (c < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  private sameOut(a: OutRow, b: OutRow): boolean {
    if (a.elementIds.length !== b.elementIds.length || a.elementIds.some((id, i) => id !== b.elementIds[i])) return false;
    if (a.varying.size !== b.varying.size) return false;
    for (const col of a.varying) if (!b.varying.has(col)) return false;
    for (let i = 0; i < a.cells.length; i++) if (!sameCell(a.cells[i] ?? null, b.cells[i] ?? null)) return false;
    if (a.highlights.size !== b.highlights.size) return false;
    for (const [k, h] of a.highlights) {
      const o = b.highlights.get(k);
      if (!o || o.tone !== h.tone || o.reason !== h.reason) return false;
    }
    for (const [k, set] of a.children) if (childSignature(set) !== childSignature(b.children.get(k))) return false;
    return a.children.size === b.children.size;
  }

  private upsertOf(r: OutRow): RowUpsert {
    const values: Record<ColumnId, CellValue> = {};
    this.plans.forEach((p, i) => {
      if (!p.expand) values[p.def.id] = r.cells[i] ?? null;
    });
    const highlights: Record<ColumnId, RowHighlight | null> = {};
    for (const p of this.plans) if (p.highlights.length > 0) highlights[p.def.id] = r.highlights.get(p.def.id) ?? null;
    const includeVarying = r.varying.size > 0 || (!this.definition.itemize && this.definition.groups.length > 0);
    return {
      rowKey: r.key,
      elementId: r.elementId,
      values,
      ...(r.children.size > 0 ? { children: Object.fromEntries(r.children) } : {}),
      ...(Object.keys(highlights).length > 0 ? { highlights } : {}),
      ...(this.definition.itemize ? {} : { elementIds: r.elementIds }),
      ...(includeVarying ? { varying: [...r.varying] } : {}),
    };
  }

  writeKeys(columnId: ColumnId): readonly string[] {
    const plan = this.plans.find((p) => p.def.id === columnId);
    if (!plan?.path) return [];
    const parameter = plan.def.kind === "parameter";
    const column = this.columnReader(plan.path, parameter);
    const keys: string[] = [];
    // Resolve the same per-class writers as planEdit, including subclasses.
    // Column names, headings and display units do not identify a model value.
    for (const id of this.candidateIds.size ? this.candidateIds : [null]) {
      const type = this.rowReader(id, plan.path, parameter, column)?.type;
      const target = type?.target;
      if (!type?.writer || !target) continue;
      const command = target.kind === "parameter" ? "set_parameters" : target.command;
      const argument = target.kind === "parameter" ? `values.${target.name}` : target.argument;
      keys.push(JSON.stringify([id, type.writer.scope, command, argument]));
    }
    return keys;
  }

  planEdit(edit: ScheduleCellEdit, draft?: TypeEditDraft): CellEditPlan {
    const out = this.outByKey.get(edit.rowKey);
    if (!out) return { ok: false, reason: "That row isn't in the schedule any more; it may have just changed." };
    const plan = this.plans.find((p) => p.def.id === edit.columnId);
    if (!plan) return { ok: false, reason: `There is no column "${edit.columnId}".` };
    if (!plan.path) return { ok: false, reason: plan.out.lockedReason ?? `"${plan.out.heading}" is calculated, so it can't be typed in.` };
    if (!this.definition.itemize && plan.totalRule && out.elementIds.length > 1) {
      return { ok: false, reason: `"${plan.out.heading}" shows the ${TOTAL_WORDS[plan.totalRule]} of the ${out.elementIds.length} elements on this row, so it can't be typed in. Itemize the schedule to edit each one.` };
    }
    const rows = out.elementIds.flatMap((id) => {
      const r = this.rowsByKey.get(id);
      return r ? [r] : [];
    });
    const first = rows[0];
    if (!first) return { ok: false, reason: "That row isn't in the schedule any more; it may have just changed." };
    const isParam = plan.def.kind === "parameter";
    const column = this.columnReader(plan.path, isParam);
    let fieldType: FieldType | null = null;
    for (const row of rows) {
      const r = this.rowReader(row.classId, plan.path, isParam, column);
      if (r) {
        fieldType = r.type;
        break;
      }
    }
    return planFieldEdit(this.elements, rows.map((r) => r.el), fieldType, edit.value, draft);
  }

  explain(rowKey: RowKey, columnId: ColumnId): string | null {
    const plan = this.plans.find((p) => p.def.id === columnId);
    const out = this.outByKey.get(rowKey);
    const row = out ? this.rowsByKey.get(out.elementId) : undefined;
    if (!plan?.formula || !row) return null;
    return formulaEngine.explain(plan.formula, this.rowValues(row.el, row.classId, [])).text;
  }
}

function sameTotals(a: ReadonlyMap<ColumnId, Measure | null>, b: ReadonlyMap<ColumnId, Measure | null>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const o = b.get(k);
    if (v === null || o === null || o === undefined) {
      if (v !== o) return false;
    } else if (v.value !== o.value || v.kind !== o.kind) return false;
  }
  return true;
}

/** Catalog sources: rows that are definitions, not placed elements. */
const CATALOGS: Readonly<Record<string, (elements: Elements) => BimElement[]>> = {
  part_types: (elements) => elementsOfKind(elements, "part_type"),
};

/** Open a schedule: build every row once and keep what each row read, for `apply`. Throws `ScheduleDefinitionError` naming every problem. */
export function openSchedule(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): ScheduleSession {
  if (isStaticScheduleDefinition(definition)) return openStaticSchedule(definition, ctx, unitSystemOf(model));
  return new Session(model, definition, ctx.viewId, ctx.revision, ctx.registry ?? builtinRegistry(), ctx.grid, ctx.phase, ctx.policy);
}

/**
 * Single canonical schedule opener shared by paper rendering, the live grid
 * server, script reads, and command validation.
 *
 * Native v2 schedules (no explicit caller registry and not a v1 profile) open
 * directly over `fieldProviderRegistry()` — a memoized strict superset of
 * `builtinRegistry()` — so provider fields such as `load.*` and `pipe.*` never
 * silently fall through to legacy record readers that return null. v1 schedules
 * keep their v1 reading.
 */
export function openScheduleWithFallback(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): ScheduleSession {
  if (isStaticScheduleDefinition(definition)) return openStaticSchedule(definition, ctx, unitSystemOf(model));
  if (!ctx.registry && definition.display.profile !== V1_SCHEDULE_PROFILE_ID) {
    return openSchedule(model, definition, { ...ctx, registry: fieldProviderRegistry() });
  }
  return openSchedule(model, definition, ctx);
}

/** Rebuild from scratch: what `apply` must always equal. */
export function buildRowSet(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): RowSet {
  return openSchedule(model, definition, ctx).rows();
}

/** A value elements store that no field declares, as a column a schedule can show. */
export interface StoredScheduleField {
  readonly path: string;
  readonly label: string;
  readonly valueType: FieldType["valueType"];
  readonly kind?: Kind;
  readonly unit?: UnitCode;
  readonly editable: boolean;
}

/**
 * The values elements store under names no field declares (a script's own
 * `values`), by the classes a schedule lists: what a field list adds from the
 * model. Ask one lister for every class; each set of classes is read once.
 */
export function storedScheduleFields(model: Pick<ScheduleModel, "elements">, registry: Registry = fieldProviderRegistry()): (classes: readonly string[]) => readonly StoredScheduleField[] {
  const readers = new FieldReaders(registry, () => model.elements);
  return (classes) => {
    const known = classes.filter((c) => registry.getClass(c) !== undefined);
    if (known.length === 0) return [];
    return readers.storedFields(known).map(({ path, type }) => ({
      path,
      label: type.label,
      valueType: type.valueType,
      ...(type.kind === undefined ? {} : { kind: type.kind }),
      ...(type.unit === undefined ? {} : { unit: type.unit }),
      editable: type.writer !== null,
    }));
  };
}

/** Every problem with a definition, in plain words (empty: it builds). */
export function validateScheduleDefinition(model: ScheduleModel, definition: ScheduleDefinitionV2, ctx: ScheduleEngineContext): readonly ScheduleProblem[] {
  if (isStaticScheduleDefinition(definition)) return validateStaticScheduleDefinition(definition);
  try {
    openScheduleWithFallback(model, definition, ctx);
    return [];
  } catch (err) {
    if (err instanceof ScheduleDefinitionError) return err.problems;
    throw err;
  }
}
