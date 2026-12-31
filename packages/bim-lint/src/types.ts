import {
  CHECK_RULE_STAGES,
  checkRuleOverridesSchema,
  linkedServiceKind,
  type CheckRuleStage,
  type CheckRuleStageFloors,
  type LinkedStraightBody,
  type LinkedSurfaceSource,
} from "@permitzip/bim-kernel";
import type { ValueBasis } from "@permitzip/bim-kernel/basis";
import { z } from "zod";
import type { Aabb, Convex, P3 } from "./geometry/convex";
import { RULESETS } from "./rulesets";

export type Severity = "error" | "warning" | "info";
export { CHECK_RULE_STAGES, type CheckRuleStage, type CheckRuleStageFloors };
export const LINT_STAGES = CHECK_RULE_STAGES;
export type LintStage = CheckRuleStage;
export type StageSeverityFloors = CheckRuleStageFloors;

/** Why `stage` is not a valid check stage, in plain words; null when valid or omitted. */
export function lintStageProblem(stage: unknown): string | null {
  if (stage === undefined) return null;
  if (typeof stage === "string" && (CHECK_RULE_STAGES as readonly string[]).includes(stage)) return null;
  return `stage is "author", "review" or "issue"; ${JSON.stringify(stage)} was given.`;
}

/** The rule packs this release ships. A pack's rules name their own (`zz`, the pack's namespace): an open string. */
export const KNOWN_RULE_PACKS = ["coordination", "placement", "clearance", "systems", "documents", "electrical", "process", "constructability"] as const;
export type KnownRulePack = (typeof KNOWN_RULE_PACKS)[number];
/** @deprecated Read `KNOWN_RULE_PACKS`; a rule's `pack` is open. */
export const RULE_PACKS = KNOWN_RULE_PACKS;
export type RulePack = KnownRulePack | (string & {});

export function isKnownRulePack(pack: string): pack is KnownRulePack {
  return (KNOWN_RULE_PACKS as readonly string[]).includes(pack);
}

export * from "./rulesets";

export const SNAPSHOT_MODES = ["off", "on_request", "after_edit", "auto_if_vision"] as const;
export type SnapshotMode = (typeof SNAPSHOT_MODES)[number];

/** A linked model element the finding involves (read-only). */
export interface LinkedRef {
  readonly modelId: string;
  readonly globalId: string;
  readonly name: string;
  readonly ifcClass: string;
}

export interface Finding {
  /** Stable: the rule, the sorted element ids and linked GlobalIds, then the subject when there is one. Acceptances suppress by it. */
  readonly id: string;
  /** The exact key written before oversized group leads were marked, when different. */
  readonly previousGroupId?: string;
  readonly rule: string;
  readonly severity: Severity;
  /** Ours, sorted. */
  readonly elementIds: readonly string[];
  /** Additional records that affect this finding's scope, outside its stable identity. */
  readonly dependencyIds?: readonly string[];
  readonly linked?: readonly LinkedRef[];
  /**
   * What the rule reviewed when that is not a model element: a library code,
   * a saved table's edition, a pricing baseline digest ("pricing_baseline:<hash>").
   * Part of the finding id so an acceptance covers this subject only and returns
   * automatically when the reviewed subject changes.
   */
  readonly subject?: string;
  /** hasPoint distinguishes a measured origin from legacy zero placeholders on level-only findings. */
  readonly at: { readonly level: string; readonly x_ft: number; readonly y_ft: number; readonly z_ft: number; readonly hasPoint?: boolean };
  /** Plain words, at most 160 characters. */
  readonly message: string;
  readonly fix?: { readonly tool: string; readonly hint: string };
  /**
   * The severity the rule itself gave this finding, when a stored or session
   * setting changed it. Absent: the finding is as the rule reports it.
   */
  readonly severityFrom?: Severity;
  /** Who changed it, lowest layer first ("firm", "project", "session"). Present with `severityFrom`. */
  readonly setBy?: readonly ("firm" | "project" | "session")[];
  /** The rule's version, so a finding is a ledger `FindingRef` (round 11 F11): a decision against another version re-opens. Absent: "1". */
  readonly ruleVersion?: string;
}

/**
 * The session's lint settings, set once (bim_lint_configure or the
 * Coordination panel), never per call. Snake case: this is what the agent
 * and the settings table see.
 *
 * `rule_overrides` is this session's own layer of per-rule settings (off or
 * on, severity, parameters). The model keeps two more layers, the firm's and
 * the project's (`lint_settings` catalog records); a check merges firm, then
 * project, then this (`effectiveLintConfig`).
 */
export const lintConfigSchema = z
  .object({
    ruleset: z.enum(RULESETS).default("default"),
    tolerance_in: z.number().min(0).max(12).default(0.5),
    soft_clearance_in: z.number().min(0).max(24).default(1),
    structure_clearance_in: z.number().min(0).max(24).default(2),
    scope_radius_ft: z.number().min(1).max(200).default(10),
    include_linked: z.boolean().default(true),
    max_findings: z.number().int().min(1).max(8).default(8),
    snapshot: z.enum(SNAPSHOT_MODES).default("off"),
    disabled_rules: z.array(z.string().min(1).max(60)).max(40).default([]),
    rule_overrides: checkRuleOverridesSchema.optional(),
    /** Optional check stage (`author`, `review`, `issue`) that applies per-stage severity floors (raise-only). */
    stage: z.enum(CHECK_RULE_STAGES).optional(),
  })
  .strict();
/** One rule's setting in a session's settings: the same shape the model stores (`checkRuleOverrideSchema`), read-only. */
export interface LintRuleOverride {
  readonly enabled?: boolean;
  readonly severity?: Severity;
  readonly stages?: StageSeverityFloors;
  readonly requireAvailable?: boolean;
  readonly params?: Readonly<Record<string, number | string | boolean | readonly string[]>>;
  /** Per-parameter value basis (shared `ValueBasis` schema, #2315). */
  readonly paramBasis?: Readonly<Record<string, ValueBasis>>;
  readonly note?: string;
}
export type LintConfig = Omit<z.infer<typeof lintConfigSchema>, "rule_overrides"> & { readonly rule_overrides?: Readonly<Record<string, LintRuleOverride>> };

export const DEFAULT_LINT_CONFIG: LintConfig = lintConfigSchema.parse({});

export function readLintConfig(raw: unknown): LintConfig {
  const parsed = lintConfigSchema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error(`Lint settings aren't readable (${issue ? `${issue.path.join(".") || "settings"}: ${issue.message}` : "invalid"})`);
}

// ---------------------------------------------------------------------------
// Linked models (read-only)

export const LINKED_KINDS = ["slab", "roof", "wall", "column", "beam", "space", "opening", "covering", "stair", "door", "window", "furniture", "mep", "other"] as const;
export type LinkedKind = (typeof LINKED_KINDS)[number];

/** One linked element as the index holds it: box, plan hull, what it is and where. */
export interface LinkedElement {
  readonly globalId: string;
  readonly name: string;
  readonly ifcClass: string;
  readonly kind: LinkedKind;
  /** Storey name it is contained in, or null. */
  readonly storey: string | null;
  /** World mm (host frame): [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly box: readonly [number, number, number, number, number, number];
  /** Plan convex hull, world mm, flat [x0, y0, x1, y1, …], at most 12 points. Absent: the box's footprint. */
  readonly hull?: readonly number[];
  /** All faces of this occurrence in the host frame, nine coordinates per triangle. Missing means bounds only. */
  readonly trianglesMm?: readonly number[];
  /** A service run's own axis and outside size, where the host could fit one to its faces. */
  readonly straight?: LinkedStraightBody;
}

export interface LinkedStorey {
  readonly name: string;
  readonly elevationMm: number;
}

/** A linked model version's index: built once per version and placement, cached by content. */
export interface LinkedModelIndex {
  /** Same id the 3D view uses for the linked model. */
  readonly modelId: string;
  /** The link itself, stable across its versions (references to its elements are kept by this). Absent from indexes cached before it was sent. */
  readonly linkId?: string;
  /** The version of the linked file, when `modelId` doesn't name it. */
  readonly versionId?: string;
  readonly label: string;
  readonly discipline: "architecture" | "structure" | "mep" | "other";
  readonly storeys: readonly LinkedStorey[];
  readonly elements: readonly LinkedElement[];
  /** The host left out some of this link's elements (see `LinkedSurfaceSource.partlyRead`). */
  readonly partlyRead?: true;
}

/**
 * Why a check can't speak for every linked model: "left_out", its settings exclude them and there are some; "not_read", the
 * host said one is missing, still loading or only partly read. Null: nothing says so, which is no proof that all were read.
 */
export type LinkedGap = "left_out" | "not_read" | null;

const LINKED_KIND_SET: ReadonlySet<string> = new Set(LINKED_KINDS);
const LINKED_DISCIPLINE_SET: ReadonlySet<string> = new Set(["architecture", "structure", "mep", "other"]);

function normalizeLinkedKind(raw: string): LinkedKind {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "curtain_wall") return "wall";
  return LINKED_KIND_SET.has(normalized) ? (normalized as LinkedKind) : "other";
}

function normalizeLinkedDiscipline(raw: LinkedSurfaceSource["discipline"]): LinkedModelIndex["discipline"] {
  return raw && LINKED_DISCIPLINE_SET.has(raw) ? (raw as LinkedModelIndex["discipline"]) : "other";
}

/**
 * Pure adapter from host/kernel `LinkedSurfaceSource` records to `bim-lint`
 * `LinkedModelIndex` records: normalizes element kinds against `LINKED_KINDS`
 * (`"curtain_wall"` -> `"wall"`, unknown -> `"other"`), preserves optional
 * storey/discipline/hull metadata, and fills safe defaults (`null` / `[]` / `"other"`).
 */
export function linkedIndexesFromSources(sources: readonly LinkedSurfaceSource[]): readonly LinkedModelIndex[] {
  return sources.map((source): LinkedModelIndex => {
    const rawLinkId = "linkId" in source ? (source as { readonly linkId?: unknown }).linkId : undefined;
    const linkId = typeof rawLinkId === "string" && rawLinkId.length > 0 ? rawLinkId : undefined;
    return {
      modelId: source.modelId,
      ...(linkId !== undefined ? { linkId } : {}),
      ...(source.versionId ? { versionId: source.versionId } : {}),
      ...(source.partlyRead ? { partlyRead: true as const } : {}),
      label: source.label,
      discipline: normalizeLinkedDiscipline(source.discipline),
      storeys: source.storeys ? source.storeys.map((s) => ({ name: s.name, elevationMm: s.elevationMm })) : [],
      elements: source.elements.map((el): LinkedElement => ({
        globalId: el.globalId,
        name: el.name,
        ifcClass: el.ifcClass,
        // A pipe, duct or conduit whose own shape is known is a service to coordinate with. One known by its box alone stays out: a box round a sloped or turned run reaches past it.
        kind: el.straight && linkedServiceKind(el.ifcClass) ? "mep" : normalizeLinkedKind(el.kind),
        storey: el.storey ?? null,
        box: el.box,
        ...(el.trianglesMm ? { trianglesMm: el.trianglesMm } : {}),
        ...(el.straight ? { straight: el.straight } : {}),
        ...(el.hull !== undefined ? { hull: el.hull } : {}),
      })),
    };
  });
}

// ---------------------------------------------------------------------------
// Shapes the engine holds per element

/** Ours or linked, as the broad phase and rules see it. */
export interface Body {
  readonly key: string;
  /** Our element id, or null for a linked element. */
  readonly elementId: string | null;
  readonly linked: LinkedRef | null;
  readonly linkedKind: LinkedKind | null;
  readonly box: Aabb;
  /** Built on demand for the narrow phase. */
  pieces(): readonly Convex[];
}

export interface NearItem {
  readonly name: string;
  readonly distanceFt: number;
  readonly direction: string;
}

export interface NearContext {
  readonly level: string | null;
  readonly room: string | null;
  readonly host: string | null;
  readonly within: readonly NearItem[];
}

export type Vec3 = P3;
