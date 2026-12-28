import { canonicalJson, parameterOfParamDef, type ParamDef, type PartInstance } from "@permitzip/bim-kernel";
import { contentHashOf, libraryItemIssues, partTypeItemSchema } from "@permitzip/bim-library";
import type { ScriptContext } from "./context";
import { jsonBytes, MAX_SCRIPT_REPORT_BYTES } from "./output";
import { onWorkingWithTouched } from "./working";

const MAX_SOURCE_CHARS = 256 * 1024;
const MAX_PARTS = 24;
const MAX_ROWS = 24;
const MAX_DIAGNOSTICS = 8;

export interface PartParameterReviewSpec {
  /** The existing project part type, exactly as the library item keys it. */
  readonly typeId: string;
  /** The JSON body of one parts/<id>.json library item, not an archive or a script. */
  readonly sourceJson: string;
  /** Optional explicit part IDs for instance-value evidence. No search for other instances. */
  readonly partIds?: readonly string[];
}

type Binding = "type" | "instance";
type ReviewStatus = "added" | "unchanged" | "conflicting";
type UseStatus = "matching_part" | "other_type" | "not_a_part" | "not_read";

export interface PartParameterSide {
  readonly label: string;
  readonly kind: ParamDef["kind"];
  readonly binding: Binding;
  readonly computed: boolean;
  /** The original token, if any, in the portable or saved definition. */
  readonly unitToken: string | null;
  /** How the kernel reads that unit, including implicit millimetres and degrees. */
  readonly quantity: { readonly kind: string; readonly unit: string } | null;
}

export interface PartParameterReviewRow {
  readonly name: string;
  readonly fieldKey: string;
  readonly status: ReviewStatus;
  readonly reason?: "duplicate_source_key" | "duplicate_target_key" | "different_definition";
  readonly changedFields: readonly string[];
  /** A duplicate key can have multiple rows. Only the first two are shown from each side. */
  readonly proposed: readonly PartParameterSide[];
  readonly existing: readonly PartParameterSide[];
  readonly proposalCount: number;
  readonly existingCount: number;
  readonly sameLabelOtherKeys: readonly string[];
  readonly usage: {
    readonly storedTypeValue: boolean;
    readonly typeTagField: boolean;
    readonly selectedPartsWithStoredValue: readonly string[];
  };
}

export type PartParameterReview = {
  readonly mode: "preview_only";
  readonly modelId: string;
  readonly revision: number;
  readonly typeId: string;
} & (
  | { readonly status: "not_checked"; readonly reason: string }
  | {
      readonly status: "review";
      readonly targetVersion: number;
      readonly targetSnapshot: "input" | "working";
      readonly source: {
        readonly itemId: string;
        readonly key: string;
        readonly revision: number;
        readonly contentHash: string;
        readonly itemHash: "matches" | "not_declared";
        readonly packageVerification: "not_checked";
      };
      readonly counts: Readonly<Record<ReviewStatus, number>>;
      readonly targetOnlyCount: number;
      readonly rows: readonly PartParameterReviewRow[];
      readonly sourceIssues: { readonly total: number; readonly messages: readonly string[] };
      readonly usage: {
        readonly scope: "supplied_parts_only";
        readonly otherUses: "not_checked";
        readonly parts: readonly { readonly id: string; readonly status: UseStatus; readonly snapshot?: "input" | "working" }[];
      };
    }
);

interface DeclaredRow { readonly def: ParamDef; readonly binding: Binding }
interface Definitions { readonly typeParams: readonly ParamDef[]; readonly instanceParams: readonly ParamDef[] }

function declaredByName(definition: Definitions): Map<string, DeclaredRow[]> {
  const out = new Map<string, DeclaredRow[]>();
  const add = (def: ParamDef, binding: Binding): void => {
    const rows = out.get(def.name) ?? [];
    rows.push({ def, binding });
    out.set(def.name, rows);
  };
  for (const def of definition.typeParams) add(def, "type");
  for (const def of definition.instanceParams) add(def, "instance");
  return out;
}

function view({ def, binding }: DeclaredRow): PartParameterSide {
  const p = parameterOfParamDef(def, binding);
  return {
    label: def.label, kind: def.kind, binding, computed: def.formula !== undefined,
    unitToken: def.unit ?? null,
    quantity: p.valueType === "quantity" && p.kind && p.storedUnit ? { kind: p.kind, unit: p.storedUnit } : null,
  };
}

function changed(a: DeclaredRow, b: DeclaredRow): string[] {
  const keys = [...new Set([...Object.keys(a.def), ...Object.keys(b.def)])].sort() as (keyof ParamDef)[];
  const differences: string[] = keys.filter((k) => canonicalJson(a.def[k] ?? null) !== canonicalJson(b.def[k] ?? null));
  if (a.binding !== b.binding) differences.unshift("binding");
  return differences;
}

/** Read one portable library item's part parameter declarations against the exact saved type key. */
export function previewParameterDefinitions(ctx: ScriptContext, spec: PartParameterReviewSpec): PartParameterReview {
  return onWorkingWithTouched(ctx, "parts.previewParameterDefinitions", (model, touched) => {
    const base = { mode: "preview_only", modelId: model.modelId, revision: model.revision, typeId: spec.typeId } as const;
    const notChecked = (reason: string): PartParameterReview => ({ ...base, status: "not_checked", reason });
    const target = model.elements[spec.typeId];
    if (target?.kind !== "part_type") return notChecked("Read the existing project part type by its exact ID.");
    if ((spec.partIds?.length ?? 0) > MAX_PARTS) return notChecked(`Supply at most ${MAX_PARTS} part IDs for this read.`);
    const partIds = [...new Set(spec.partIds ?? [])].sort();
    if (jsonBytes(partIds) > 1600) return notChecked("Supply fewer or shorter part IDs so the instance-use receipt fits in the report.");
    if (typeof spec.sourceJson !== "string" || spec.sourceJson.length > MAX_SOURCE_CHARS) return notChecked("Supply one part-type library item as JSON, at most 262144 text characters.");
    let input: unknown;
    try {
      input = JSON.parse(spec.sourceJson);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return notChecked("This is not valid part-type library JSON.");
    }
    const source = partTypeItemSchema.safeParse(input);
    if (!source.success) {
      const field = source.error.issues[0]?.path.join(".");
      return notChecked(`This is not a native part-type library item${field ? ` (${field})` : ""}.`);
    }
    const body = source.data;
    if (body.key !== target.id) return notChecked(`The library item's type key ${body.key} does not match the project type ID ${target.id}.`);
    const item = { type: "part_type", body } as const;
    const contentHash = contentHashOf(item);
    if (body.contentHash !== undefined && body.contentHash !== contentHash) return notChecked("The part-type item's content does not match its stated hash.");

    const warnings = libraryItemIssues(item);
    const candidates = declaredByName(body.definition);
    const existing = declaredByName(target.definition);
    const known: PartInstance[] = [];
    const changedIds = new Set(touched);
    const parts = partIds.map((id) => {
      const p = model.elements[id];
      let status: UseStatus = !p ? "not_read" : p.kind !== "part" ? "not_a_part" : "other_type";
      if (p?.kind === "part" && p.typeId === target.id) {
        known.push(p);
        status = "matching_part";
      }
      const snapshot: "input" | "working" | undefined = p ? (changedIds.has(id) ? "working" : "input") : undefined;
      return { id, status, ...(snapshot ? { snapshot } : {}) };
    });
    const counts: Record<ReviewStatus, number> = { added: 0, unchanged: 0, conflicting: 0 };
    const byStatus: Record<ReviewStatus, PartParameterReviewRow[]> = { added: [], unchanged: [], conflicting: [] };
    for (const [name, proposed] of [...candidates].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const before = existing.get(name) ?? [];
      const [next] = proposed;
      if (!next) continue;
      const fields = before[0] && before.length === 1 && proposed.length === 1 ? changed(before[0], next) : [];
      const reason = proposed.length > 1 ? "duplicate_source_key" : before.length > 1 ? "duplicate_target_key" : fields.length ? "different_definition" : undefined;
      const status = reason ? "conflicting" : before.length ? "unchanged" : "added";
      counts[status]++;
      if (byStatus[status].length >= MAX_ROWS) continue;
      const nativeKey = parameterOfParamDef(next.def, next.binding).key;
      const sameLabelOtherKeys = [...existing].flatMap(([other, rows]) => {
        const [row] = rows;
        return row && other !== name && rows.some((p) => proposed.some((n) => n.def.label === p.def.label)) ? [parameterOfParamDef(row.def, row.binding).key] : [];
      }).sort().slice(0, MAX_DIAGNOSTICS);
      byStatus[status].push({
        name, fieldKey: nativeKey, status, ...(reason ? { reason } : {}), changedFields: fields,
        proposed: proposed.slice(0, 2).map(view), existing: before.slice(0, 2).map(view),
        proposalCount: proposed.length, existingCount: before.length, sameLabelOtherKeys,
        usage: {
          storedTypeValue: Object.hasOwn(target.definition.typeValues, name),
          typeTagField: target.definition.tagFields.includes(name),
          selectedPartsWithStoredValue: known.filter((p) => Object.hasOwn(p.values, name)).map((p) => p.id),
        },
      });
    }
    const rows: PartParameterReviewRow[] = [];
    const receipt: PartParameterReview = {
      ...base, status: "review", targetVersion: target.version, targetSnapshot: changedIds.has(target.id) ? "working" : "input",
      source: { itemId: body.id, key: body.key, revision: body.revision, contentHash,
        itemHash: body.contentHash === undefined ? "not_declared" : "matches", packageVerification: "not_checked" },
      counts, targetOnlyCount: [...existing.keys()].filter((name) => !candidates.has(name)).length,
      rows,
      sourceIssues: { total: warnings.length, messages: warnings.slice(0, MAX_DIAGNOSTICS).map((text) => text.slice(0, 220)) },
      usage: { scope: "supplied_parts_only", otherUses: "not_checked", parts },
    };
    // Report caps apply to encoded bytes, not character counts or number of rows.
    for (const row of [...byStatus.conflicting, ...byStatus.added, ...byStatus.unchanged].slice(0, MAX_ROWS)) {
      rows.push(row);
      if (jsonBytes(receipt) > MAX_SCRIPT_REPORT_BYTES - 1024) {
        rows.pop();
        break;
      }
    }
    return receipt;
  });
}
