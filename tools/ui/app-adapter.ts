// SPDX-License-Identifier: Apache-2.0
//
// First slice of permitzip/mutinybim#3527:
// Declarative computer-use app adapter schema (Zod z.looseObject), loader,
// read-only dry-run precondition/route planner, outside-the-app postcondition
// verifier, window title normaliser, exact window binding record, and session
// process fingerprint ownership registry.
//
// Core invariants:
// - Adapters are data validated once at the boundary via Zod `z.looseObject`,
//   never executable code and never MCP tools (core pack remains <= 10 tools).
// - Scripts first: route preference is strictly `cli` -> `file` -> `screen`.
// - A `cli` route that writes directly into a MutinyBIM model is forbidden;
//   model edits go only through check -> run -> preview -> human approval.
// - Executables are allow-listed path patterns + CNSA 2.0 `sha384` digests +
//   templated argv arrays, never invoked through a shell.
// - Postconditions are verified strictly outside the app (file existence,
//   mtime > runStartMs, minimum size, format parse); UI toasts and app
//   messages are recorded for diagnostics only and never counted as proof.
// - Window binding normalises dash variants, zero-width/invisible format chars,
//   whitespace, and case, requires EXACTLY ONE match (refusing 0 or >1 with
//   all candidates), tracks per-window handles and tree baselines, and fails
//   closed on window close or owner change without falling through to siblings.
// - Process ownership is recorded only via the host-side spawn registrar using
//   `{ pid, startTimeMs, executablePath }`, re-checked before every close/kill;
//   reused PIDs, user-started processes, and adapter/tool-arg PID injection
//   are strictly refused.

import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  canonicalBytes,
  parseContentDigest,
  sha384Digest,
} from "@permitzip/bim-authorship";
import { z } from "zod";

export const APP_ADAPTER_SCHEMA_VERSION = 1 as const;

export const ROUTE_PREFERENCE_ORDER = ["cli", "file", "screen"] as const;
export type AdapterRouteKind = (typeof ROUTE_PREFERENCE_ORDER)[number];

export const SIDE_EFFECT_DANGER_LEVELS = ["none", "low", "medium", "high", "critical"] as const;
export type SideEffectDangerLevel = (typeof SIDE_EFFECT_DANGER_LEVELS)[number];

export const SIDE_EFFECT_POLICY_ACTIONS = ["allow", "ask", "refuse"] as const;
export type SideEffectPolicyAction = (typeof SIDE_EFFECT_POLICY_ACTIONS)[number];

export const OPEN_READ_ONLY_MODES = ["read_only_flag", "disposable_copy"] as const;
export type OpenReadOnlyMode = (typeof OPEN_READ_ONLY_MODES)[number];

/** Exact CNSA 2.0 `sha384:<96 lowercase hex>` content digest validated via `@permitzip/bim-authorship`. */
export type Sha384Digest = `sha384:${string}`;

const ADAPTER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const OUTPUT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const PLACEHOLDER_RE = /\{\{([^}]*)\}\}/g;
const VALID_PLACEHOLDER_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SHELL_METACHAR_RE = /[;&|`$><\r\n\0]/;
const PATH_TRAVERSAL_SEGMENT_RE = /(?:^|[\\/])\.\.(?:$|[\\/])/;

const DISALLOWED_SHELL_BASENAMES = new Set<string>([
  "sh",
  "dash",
  "ash",
  "bash",
  "zsh",
  "csh",
  "tcsh",
  "ksh",
  "fish",
  "cmd",
  "cmd.exe",
  "command.com",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
  "wscript",
  "wscript.exe",
  "cscript",
  "cscript.exe",
  "osascript",
]);

const DIRECT_MUTINY_MODEL_WRITE_PATTERNS: readonly RegExp[] = [
  /\bbim[_-]?apply[_-]?output\b/i,
  /\bmutinybim[_-]?mcp\b/i,
  /\bbim[_-]?authority\b/i,
  /--(?:write|mutate|apply|commit|push)[_-]?(?:mutiny[_-]?)?model\b/i,
  /\bws(?:s)?:\/\/[^\s]+\/sync\b/i,
  /\/api\/models\/[^\s/]+\/(?:commands|commits|apply)\b/i,
];

function isValidSha384Digest(value: unknown): value is Sha384Digest {
  return typeof value === "string" && parseContentDigest(value)?.alg === "sha384";
}

export const Sha384DigestSchema = z
  .string()
  .refine((value): value is Sha384Digest => isValidSha384Digest(value), {
    message: "Expected a CNSA 2.0 sha384:<96 lowercase hex> digest (md5, sha1, sha256, and bare hashes are refused).",
  });

/**
 * Constant-time equality for two CNSA 2.0 `sha384:<96 lowercase hex>` digests.
 * Refuses malformed or non-sha384 inputs before comparing bytes.
 */
export function timingSafeEqualSha384(expected: string, actual: string): boolean {
  if (!isValidSha384Digest(expected) || !isValidSha384Digest(actual)) return false;
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf);
}

/** Compute a deterministic CNSA 2.0 `sha384:<hex>` digest over bytes or canonical JSON. */
export function computeSha384Digest(value: Uint8Array | unknown): Sha384Digest {
  if (value instanceof Uint8Array) {
    return sha384Digest(value) as Sha384Digest;
  }
  return sha384Digest(canonicalBytes(value)) as Sha384Digest;
}

function isAbsolutePathPattern(pattern: string): boolean {
  if (pattern.startsWith("/")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(pattern)) return true;
  return false;
}

function extractBasenameLower(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter((segment) => segment.length > 0);
  const last = parts[parts.length - 1] ?? "";
  return last.toLowerCase();
}

function validateExecutablePathPattern(pattern: string): string | null {
  if (pattern.trim().length === 0) return "Executable pathPattern must be non-empty.";
  if (CONTROL_CHAR_RE.test(pattern)) return "Executable pathPattern must not contain control characters.";
  if (SHELL_METACHAR_RE.test(pattern)) {
    return "Executable pathPattern must not contain shell metacharacters.";
  }
  if (!isAbsolutePathPattern(pattern)) {
    return "Executable pathPattern must be an absolute path pattern (POSIX '/...' or Windows 'C:\\...').";
  }
  if (PATH_TRAVERSAL_SEGMENT_RE.test(pattern)) {
    return "Executable pathPattern must not contain '..' path traversal segments.";
  }
  if (pattern.includes("**")) {
    return "Executable pathPattern must not use recursive '**' globs.";
  }
  const base = extractBasenameLower(pattern);
  if (DISALLOWED_SHELL_BASENAMES.has(base)) {
    return `Shell executable '${base}' is forbidden; invoke the target application directly without a shell.`;
  }
  if (base.includes("*")) {
    return "Executable basename must be pinned explicitly without wildcards.";
  }
  return null;
}

function validateTemplateArg(arg: string, index: number): string | null {
  if (CONTROL_CHAR_RE.test(arg)) {
    return `argsTemplate[${index}] must not contain control characters or newlines.`;
  }
  // Remove valid {{var}} placeholders before checking for shell metacharacters so
  // template braces are permitted while `; | & \` $ > <` remain strictly refused.
  const stripped = arg.replace(PLACEHOLDER_RE, (_match, rawName: string) => {
    return VALID_PLACEHOLDER_NAME_RE.test(rawName) ? "" : "{{INVALID}}";
  });
  if (stripped.includes("{{INVALID}}") || stripped.includes("{{") || stripped.includes("}}")) {
    return `argsTemplate[${index}] contains an invalid template placeholder; use {{identifier}}.`;
  }
  if (SHELL_METACHAR_RE.test(stripped)) {
    return `argsTemplate[${index}] contains forbidden shell metacharacters; arguments are passed as argv without a shell.`;
  }
  return null;
}

function detectDirectMutinyModelWrite(parts: readonly string[]): string | null {
  for (const part of parts) {
    for (const pattern of DIRECT_MUTINY_MODEL_WRITE_PATTERNS) {
      if (pattern.test(part)) {
        return `CLI route appears to target direct MutinyBIM model mutation (${pattern.source}); model edits must go through bim_check_output -> bim_run_script -> preview -> bim_apply_output.`;
      }
    }
  }
  return null;
}

function hasForbiddenShellFlag(obj: Record<string, unknown>): string | null {
  if (obj["shell"] === true || typeof obj["shell"] === "string") {
    return "Shell execution ('shell') is strictly forbidden; executables must run directly with argv arrays.";
  }
  if (obj["useShell"] === true || obj["use_shell"] === true) {
    return "Shell execution ('useShell') is strictly forbidden; executables must run directly with argv arrays.";
  }
  if (typeof obj["shellCommand"] === "string" || typeof obj["shell_command"] === "string") {
    return "Shell command strings ('shellCommand') are strictly forbidden; use executable + argsTemplate.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Zod (z.looseObject) App Adapter Schema (#3527 additions 1-7)
// ---------------------------------------------------------------------------

/** Addition 1: Preconditions that must hold before any run starts. */
export const FileExistsPreconditionSchema = z.looseObject({
  kind: z.literal("file_exists"),
  id: z.string().trim().min(1).optional(),
  pathTemplate: z.string().trim().min(1),
  required: z.boolean().default(true),
  description: z.string().trim().min(1).optional(),
});

export const AppInstalledPreconditionSchema = z.looseObject({
  kind: z.literal("app_installed"),
  id: z.string().trim().min(1).optional(),
  appId: z.string().trim().min(1).optional(),
  executablePathPattern: z.string().trim().min(1).optional(),
  allowedVersions: z.array(z.string().trim().min(1)).min(1),
  required: z.boolean().default(true),
  description: z.string().trim().min(1).optional(),
});

export const NoOtherCopyOpenPreconditionSchema = z.looseObject({
  kind: z.literal("no_other_copy_open"),
  id: z.string().trim().min(1).optional(),
  pathTemplate: z.string().trim().min(1),
  matchBy: z.enum(["path", "filename", "title"]).default("filename"),
  required: z.boolean().default(true),
  description: z.string().trim().min(1).optional(),
});

export const AdapterPreconditionSchema = z.discriminatedUnion("kind", [
  FileExistsPreconditionSchema,
  AppInstalledPreconditionSchema,
  NoOtherCopyOpenPreconditionSchema,
]);

export type AdapterPrecondition = z.infer<typeof AdapterPreconditionSchema>;

/** Addition 6: Allow-listed executable path pattern + CNSA 2.0 sha384 digest + argv template. */
export const AdapterExecutableSchema = z
  .looseObject({
    pathPattern: z.string().trim().min(1),
    sha384: Sha384DigestSchema,
    argsTemplate: z.array(z.string()).default([]),
    helperProcessRules: z
      .looseObject({
        noShell: z.literal(true).default(true),
        timeoutMs: z.number().int().positive().max(30 * 60 * 1000).optional(),
        noNetwork: z.boolean().optional(),
      })
      .optional(),
  })
  .superRefine((exec, ctx) => {
    const shellErr = hasForbiddenShellFlag(exec);
    if (shellErr) {
      ctx.addIssue({ code: "custom", path: ["shell"], message: shellErr });
    }
    const pathErr = validateExecutablePathPattern(exec.pathPattern);
    if (pathErr) {
      ctx.addIssue({ code: "custom", path: ["pathPattern"], message: pathErr });
    }
    for (let i = 0; i < exec.argsTemplate.length; i += 1) {
      const argErr = validateTemplateArg(exec.argsTemplate[i] ?? "", i);
      if (argErr) {
        ctx.addIssue({ code: "custom", path: ["argsTemplate", i], message: argErr });
      }
    }
  });

export type AdapterExecutable = z.infer<typeof AdapterExecutableSchema>;

/** Addition 2: Routes in preference order (`cli` -> `file` -> `screen`). */
export const CliRouteSchema = z
  .looseObject({
    kind: z.literal("cli"),
    id: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    argsTemplate: z.array(z.string()).min(1),
    executable: AdapterExecutableSchema.optional(),
    writesToMutinyModel: z.boolean().optional(),
    targetKind: z.string().trim().min(1).optional(),
  })
  .superRefine((route, ctx) => {
    const shellErr = hasForbiddenShellFlag(route);
    if (shellErr) {
      ctx.addIssue({ code: "custom", path: ["shell"], message: shellErr });
    }
    if (route.writesToMutinyModel === true) {
      ctx.addIssue({
        code: "custom",
        path: ["writesToMutinyModel"],
        message:
          "A cli route that writes directly into a MutinyBIM model is forbidden; files enter a model only through a kit import script and human approval.",
      });
    }
    if (
      route.targetKind &&
      /^(?:mutiny[_-]?model|bim[_-]?model|model[_-]?write|model[_-]?sync)$/i.test(route.targetKind)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["targetKind"],
        message:
          "A cli route targeting direct MutinyBIM model mutation is forbidden; use a kit import script through check -> run -> preview -> approve.",
      });
    }
    for (let i = 0; i < route.argsTemplate.length; i += 1) {
      const argErr = validateTemplateArg(route.argsTemplate[i] ?? "", i);
      if (argErr) {
        ctx.addIssue({ code: "custom", path: ["argsTemplate", i], message: argErr });
      }
    }
    const writeErr = detectDirectMutinyModelWrite([
      ...route.argsTemplate,
      ...(route.executable ? [route.executable.pathPattern, ...route.executable.argsTemplate] : []),
    ]);
    if (writeErr) {
      ctx.addIssue({ code: "custom", path: ["argsTemplate"], message: writeErr });
    }
  });

export const FileRouteSchema = z
  .looseObject({
    kind: z.literal("file"),
    id: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    format: z.string().trim().min(1),
    operation: z.enum(["read", "write", "convert"]).default("read"),
    writesToMutinyModel: z.boolean().optional(),
  })
  .superRefine((route, ctx) => {
    if (route.writesToMutinyModel === true) {
      ctx.addIssue({
        code: "custom",
        path: ["writesToMutinyModel"],
        message: "A file route cannot write directly into a MutinyBIM model; use a kit import script.",
      });
    }
  });

export const ScreenRouteSchema = z
  .looseObject({
    kind: z.literal("screen"),
    id: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    windowTitlePattern: z.string().trim().min(1),
    matchMode: z.enum(["exact", "contains"]).default("contains"),
    expectedWindows: z.array(z.string().trim().min(1)).optional(),
    openHint: z.string().trim().min(1).optional(),
    exportHint: z.string().trim().min(1).optional(),
    closeWithoutSavingHint: z.string().trim().min(1).optional(),
  })
  .superRefine((route, ctx) => {
    if (normalizeWindowTitle(route.windowTitlePattern).length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["windowTitlePattern"],
        message: "windowTitlePattern must contain visible characters after title normalisation.",
      });
    }
  });

export const AdapterRouteSchema = z.discriminatedUnion("kind", [
  CliRouteSchema,
  FileRouteSchema,
  ScreenRouteSchema,
]);

export type CliRoute = z.infer<typeof CliRouteSchema>;
export type FileRoute = z.infer<typeof FileRouteSchema>;
export type ScreenRoute = z.infer<typeof ScreenRouteSchema>;
export type AdapterRoute = z.infer<typeof AdapterRouteSchema>;

/** Addition 4: Named output files read by the evaluator. */
export const AdapterOutputSchema = z.looseObject({
  name: z
    .string()
    .trim()
    .regex(OUTPUT_NAME_RE, "Output name must be 1-128 characters [a-zA-Z0-9._-]."),
  pathTemplate: z.string().trim().min(1),
  format: z.string().trim().min(1),
  description: z.string().trim().min(1).optional(),
});

export type AdapterOutput = z.infer<typeof AdapterOutputSchema>;

/** Addition 3: Postconditions checked strictly from outside the app. */
export const OutputExistsPostconditionSchema = z.looseObject({
  kind: z.literal("output_exists"),
  outputName: z.string().trim().min(1),
  description: z.string().trim().min(1).optional(),
});

export const NewerThanRunStartPostconditionSchema = z.looseObject({
  kind: z.literal("newer_than_run_start"),
  outputName: z.string().trim().min(1),
  minSkewMs: z.number().int().min(0).default(0),
  description: z.string().trim().min(1).optional(),
});

export const MinSizeBytesPostconditionSchema = z.looseObject({
  kind: z.literal("min_size_bytes"),
  outputName: z.string().trim().min(1),
  minBytes: z.number().int().positive(),
  description: z.string().trim().min(1).optional(),
});

export const FormatParsePostconditionSchema = z.looseObject({
  kind: z.literal("format_parse"),
  outputName: z.string().trim().min(1),
  format: z.string().trim().min(1),
  description: z.string().trim().min(1).optional(),
});

export const AdapterPostconditionSchema = z.discriminatedUnion("kind", [
  OutputExistsPostconditionSchema,
  NewerThanRunStartPostconditionSchema,
  MinSizeBytesPostconditionSchema,
  FormatParsePostconditionSchema,
]);

export type AdapterPostcondition = z.infer<typeof AdapterPostconditionSchema>;

/** Addition 5: Side effects feeding policy allow / ask / refuse. */
export const AdapterSideEffectsSchema = z.looseObject({
  may_change: z.array(z.string().trim().min(1)),
  reversible: z.boolean(),
  danger: z.enum(SIDE_EFFECT_DANGER_LEVELS),
  notes: z.string().trim().min(1).optional(),
});

export type AdapterSideEffects = z.infer<typeof AdapterSideEffectsSchema>;

/** Addition 7: Read-only open or disposable copy mode to avoid save prompts. */
export const OpenReadOnlyFlagSchema = z
  .looseObject({
    mode: z.literal("read_only_flag"),
    args: z.array(z.string().trim().min(1)).min(1),
    avoidSavePrompts: z.literal(true).default(true),
    notes: z.string().trim().min(1).optional(),
  })
  .superRefine((cfg, ctx) => {
    for (let i = 0; i < cfg.args.length; i += 1) {
      const argErr = validateTemplateArg(cfg.args[i] ?? "", i);
      if (argErr) {
        ctx.addIssue({ code: "custom", path: ["args", i], message: argErr });
      }
    }
  });

export const OpenDisposableCopySchema = z.looseObject({
  mode: z.literal("disposable_copy"),
  copyPrefix: z.string().trim().min(1).default("mutinybim-ro-"),
  cleanupAfterRun: z.boolean().default(true),
  avoidSavePrompts: z.literal(true).default(true),
  notes: z.string().trim().min(1).optional(),
});

export const AdapterOpenReadOnlySchema = z.discriminatedUnion("mode", [
  OpenReadOnlyFlagSchema,
  OpenDisposableCopySchema,
]);

export type AdapterOpenReadOnly = z.infer<typeof AdapterOpenReadOnlySchema>;

/** Complete declarative App Adapter schema (`z.looseObject`). */
export const AppAdapterSchema = z
  .looseObject({
    schemaVersion: z.literal(APP_ADAPTER_SCHEMA_VERSION),
    id: z.string().trim().regex(ADAPTER_ID_RE, "Adapter id must be a lowercase slug (1-128 chars)."),
    name: z.string().trim().min(1).max(200),
    appId: z.string().trim().min(1).max(128),
    description: z.string().trim().min(1).optional(),
    preconditions: z.array(AdapterPreconditionSchema).min(1),
    routes: z.array(AdapterRouteSchema).min(1),
    postconditions: z.array(AdapterPostconditionSchema).min(1),
    outputs: z.array(AdapterOutputSchema).min(1),
    side_effects: AdapterSideEffectsSchema,
    executable: AdapterExecutableSchema,
    open_read_only: AdapterOpenReadOnlySchema,
  })
  .superRefine((adapter, ctx) => {
    const shellErr = hasForbiddenShellFlag(adapter);
    if (shellErr) {
      ctx.addIssue({ code: "custom", path: ["shell"], message: shellErr });
    }

    // Ensure unique output names and that every postcondition references a declared output.
    const outputNames = new Set<string>();
    for (let i = 0; i < adapter.outputs.length; i += 1) {
      const out = adapter.outputs[i];
      if (!out) continue;
      if (outputNames.has(out.name)) {
        ctx.addIssue({
          code: "custom",
          path: ["outputs", i, "name"],
          message: `Duplicate output name '${out.name}'.`,
        });
      }
      outputNames.add(out.name);
    }

    for (let i = 0; i < adapter.postconditions.length; i += 1) {
      const post = adapter.postconditions[i];
      if (!post) continue;
      if (!outputNames.has(post.outputName)) {
        ctx.addIssue({
          code: "custom",
          path: ["postconditions", i, "outputName"],
          message: `Postcondition references undeclared output '${post.outputName}'.`,
        });
      }
    }

    // Ensure routes do not list duplicates of the same route kind and respect
    // cli -> file -> screen preference order (no screen listed before cli/file).
    const seenKinds = new Set<AdapterRouteKind>();
    let highestOrderSeen = -1;
    for (let i = 0; i < adapter.routes.length; i += 1) {
      const route = adapter.routes[i];
      if (!route) continue;
      if (seenKinds.has(route.kind)) {
        ctx.addIssue({
          code: "custom",
          path: ["routes", i, "kind"],
          message: `Duplicate route kind '${route.kind}'; declare at most one route per kind.`,
        });
      }
      seenKinds.add(route.kind);
      const orderIndex = ROUTE_PREFERENCE_ORDER.indexOf(route.kind);
      if (orderIndex < highestOrderSeen) {
        ctx.addIssue({
          code: "custom",
          path: ["routes", i, "kind"],
          message: `Routes must be declared in preference order cli -> file -> screen (found '${route.kind}' after a lower-preference route).`,
        });
      }
      highestOrderSeen = Math.max(highestOrderSeen, orderIndex);

      if (route.kind === "cli") {
        const execToCheck = route.executable ?? adapter.executable;
        const writeErr = detectDirectMutinyModelWrite([
          execToCheck.pathPattern,
          ...execToCheck.argsTemplate,
          ...route.argsTemplate,
        ]);
        if (writeErr) {
          ctx.addIssue({ code: "custom", path: ["routes", i], message: writeErr });
        }
      }
    }
  });

export type AppAdapter = z.infer<typeof AppAdapterSchema>;

// ---------------------------------------------------------------------------
// 2. Adapter Loader (Boundary Validation Once)
// ---------------------------------------------------------------------------

export interface AdapterValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type ParseAppAdapterResult =
  | { readonly ok: true; readonly adapter: AppAdapter }
  | {
      readonly ok: false;
      readonly errorCode: "INVALID_JSON" | "INVALID_ADAPTER_SCHEMA" | "FILE_READ_FAILED";
      readonly source: string;
      readonly message: string;
      readonly issues: readonly AdapterValidationIssue[];
    };

export function parseAppAdapter(raw: unknown, sourceLabel = "<adapter>"): ParseAppAdapterResult {
  const parsed = AppAdapterSchema.safeParse(raw);
  if (parsed.success) {
    return { ok: true, adapter: parsed.data };
  }
  const issues: AdapterValidationIssue[] = parsed.error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join(".") : "$",
    message: issue.message,
  }));
  const summary = issues.map((i) => `${i.path}: ${i.message}`).join("; ");
  return {
    ok: false,
    errorCode: "INVALID_ADAPTER_SCHEMA",
    source: sourceLabel,
    message: `Invalid app adapter in ${sourceLabel}: ${summary}`,
    issues,
  };
}

export function loadAppAdapterFromJson(
  jsonText: string,
  sourceLabel = "<adapter.json>",
): ParseAppAdapterResult {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText) as unknown;
  } catch (err) {
    const detail = err instanceof Error ? err.message : "malformed JSON";
    return {
      ok: false,
      errorCode: "INVALID_JSON",
      source: sourceLabel,
      message: `Failed to parse app adapter JSON in ${sourceLabel}: ${detail}`,
      issues: [{ path: "$", message: detail }],
    };
  }
  return parseAppAdapter(raw, sourceLabel);
}

export function loadAppAdapterFile(filePath: string): ParseAppAdapterResult {
  let contents: string;
  try {
    contents = readFileSync(filePath, "utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unreadable file";
    return {
      ok: false,
      errorCode: "FILE_READ_FAILED",
      source: filePath,
      message: `Failed to read app adapter file ${filePath}: ${detail}`,
      issues: [{ path: "$", message: detail }],
    };
  }
  return loadAppAdapterFromJson(contents, filePath);
}

// ---------------------------------------------------------------------------
// 3. Policy Side-Effect Mapping & Safe Arg Template Rendering
// ---------------------------------------------------------------------------

export interface SideEffectsPolicyDecision {
  readonly action: SideEffectPolicyAction;
  readonly reason: string;
}

/**
 * Pure policy mapping from declared adapter `side_effects` to `allow`, `ask`, or `refuse`.
 * - `critical` danger or irreversible `high` danger -> `refuse`
 * - `medium` / `high` danger or irreversible `low` -> `ask`
 * - `none` / reversible `low` -> `allow`
 */
export function evaluateSideEffectsPolicy(
  sideEffects: AdapterSideEffects,
): SideEffectsPolicyDecision {
  if (sideEffects.danger === "critical") {
    return {
      action: "refuse",
      reason: "Adapter declares critical side-effect danger level.",
    };
  }
  if (sideEffects.danger === "high" && !sideEffects.reversible) {
    return {
      action: "refuse",
      reason: "Adapter declares high, irreversible side effects.",
    };
  }
  if (sideEffects.danger === "high" || sideEffects.danger === "medium") {
    return {
      action: "ask",
      reason: `Adapter declares ${sideEffects.danger} side-effect danger; human approval required.`,
    };
  }
  if (!sideEffects.reversible && sideEffects.may_change.length > 0) {
    return {
      action: "ask",
      reason: "Adapter declares irreversible machine changes; human approval required.",
    };
  }
  return {
    action: "allow",
    reason: `Adapter declares ${sideEffects.danger}, reversible side effects.`,
  };
}

export type RenderTemplateResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: string };

export function renderSafeTemplate(
  template: string,
  variables: Readonly<Record<string, string>>,
): RenderTemplateResult {
  let failureReason: string | null = null;
  const rendered = template.replace(PLACEHOLDER_RE, (_match, rawName: string) => {
    if (!VALID_PLACEHOLDER_NAME_RE.test(rawName)) {
      failureReason = `Invalid template variable '${rawName}'.`;
      return "";
    }
    if (!Object.prototype.hasOwnProperty.call(variables, rawName)) {
      failureReason = `Missing required template variable '${rawName}'.`;
      return "";
    }
    const value = variables[rawName];
    if (typeof value !== "string" || CONTROL_CHAR_RE.test(value)) {
      failureReason = `Variable '${rawName}' contains forbidden control characters.`;
      return "";
    }
    return value;
  });
  if (failureReason !== null) {
    return { ok: false, reason: failureReason };
  }
  return { ok: true, value: rendered };
}

export type RenderArgvResult =
  | { readonly ok: true; readonly argv: readonly string[] }
  | { readonly ok: false; readonly reason: string };

export function renderSafeArgv(
  argsTemplate: readonly string[],
  variables: Readonly<Record<string, string>>,
): RenderArgvResult {
  const argv: string[] = [];
  for (let i = 0; i < argsTemplate.length; i += 1) {
    const rawArg = argsTemplate[i] ?? "";
    const argCheck = validateTemplateArg(rawArg, i);
    if (argCheck) {
      return { ok: false, reason: argCheck };
    }
    const rendered = renderSafeTemplate(rawArg, variables);
    if (!rendered.ok) {
      return rendered;
    }
    argv.push(rendered.value);
  }
  return { ok: true, argv };
}

/**
 * Matches a concrete executable path against an allow-listed path pattern.
 * Supports single-segment `*` wildcards (e.g. `C:\Program Files\FreeCAD *\bin\FreeCADCmd.exe`)
 * without crossing path separators.
 */
export function matchesExecutablePathPattern(pattern: string, concretePath: string): boolean {
  if (validateExecutablePathPattern(pattern) !== null) return false;
  if (concretePath.trim().length === 0 || CONTROL_CHAR_RE.test(concretePath)) return false;
  if (PATH_TRAVERSAL_SEGMENT_RE.test(concretePath)) return false;

  const normPattern = pattern.replace(/\\/g, "/");
  const normPath = concretePath.replace(/\\/g, "/");
  const caseInsensitive = /^[a-zA-Z]:\//.test(normPattern);

  const escaped = normPattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*");
  const regex = new RegExp(`^${escaped}$`, caseInsensitive ? "i" : "");
  return regex.test(normPath);
}

// ---------------------------------------------------------------------------
// 4. Pure Window Title Normaliser (#3527)
// ---------------------------------------------------------------------------

// Invisible / zero-width format characters, variation selectors, Hangul fillers,
// and ASCII/C1 control characters (excluding regular whitespace).
const INVISIBLE_TITLE_CHARS_RE =
  /[\p{Cf}\uFE00-\uFE0F\u180E\u3164\uFFA0\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;

// All Unicode Dash_Punctuation (\p{Pd}: hyphen, non-breaking hyphen, figure dash,
// en-dash, em-dash, horizontal bar, small/fullwidth hyphens, two/three-em dashes)
// plus mathematical minus sign (U+2212) and hyphen bullet (U+2043).
const DASH_VARIANTS_RE = /[\p{Pd}\u2212\u2043]/gu;

// Any Unicode whitespace sequence (including NBSP, thin/en/em spaces, tabs, newlines).
const TITLE_WHITESPACE_RE = /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;

/**
 * Normalises a desktop window title for exact, unambiguous binding:
 * 1. NFKC canonicalisation
 * 2. Strips zero-width & invisible Unicode format characters (`Cf`, ZWSP, ZWNJ,
 *    ZWJ, BOM, soft hyphen, bidi marks, control chars)
 * 3. Normalises hyphen / en-dash / em-dash / figure-dash / minus variants to `-`
 * 4. Collapses Unicode whitespace to single ASCII spaces and trims
 * 5. Case-folds to lowercase
 */
export function normalizeWindowTitle(title: string): string {
  return title
    .normalize("NFKC")
    .replace(INVISIBLE_TITLE_CHARS_RE, "")
    .replace(DASH_VARIANTS_RE, "-")
    .replace(TITLE_WHITESPACE_RE, " ")
    .trim()
    .toLowerCase();
}

// ---------------------------------------------------------------------------
// 5. OS-Boundary Window & Process Schemas (`z.looseObject`)
// ---------------------------------------------------------------------------

/** Process info coming from the OS boundary, validated once where it enters. */
export const OsProcessInfoSchema = z.looseObject({
  pid: z.number().int().positive(),
  startTimeMs: z.number().int().nonnegative(),
  executablePath: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !CONTROL_CHAR_RE.test(value), {
      message: "executablePath must not contain control characters.",
    }),
  alive: z.boolean().default(true),
});

export type OsProcessInfo = z.infer<typeof OsProcessInfoSchema>;

/** Window info coming from the OS boundary, validated once where it enters. */
export const OsWindowInfoSchema = z.looseObject({
  windowId: z.string().trim().min(1),
  title: z.string(),
  pid: z.number().int().positive(),
  processStartTimeMs: z.number().int().nonnegative(),
  executablePath: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !CONTROL_CHAR_RE.test(value), {
      message: "executablePath must not contain control characters.",
    }),
  isOpen: z.boolean().default(true),
});

export type OsWindowInfo = z.infer<typeof OsWindowInfoSchema>;

export const OsWindowListSchema = z.array(OsWindowInfoSchema);

export interface ProcessFingerprint {
  readonly pid: number;
  readonly startTimeMs: number;
  readonly executablePath: string;
}

export function normalizeExecutablePath(executablePath: string): string {
  const trimmed = executablePath.trim().replace(/\\/g, "/");
  // Normalize Windows drive-letter casing while keeping POSIX paths case-sensitive.
  if (/^[a-zA-Z]:\//.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return path.posix.normalize(trimmed);
}

export type VerifyProcessFingerprintResult =
  | { readonly ok: true; readonly fingerprint: ProcessFingerprint }
  | {
      readonly ok: false;
      readonly code:
        | "invalid_process_info"
        | "process_not_running"
        | "pid_mismatch"
        | "pid_reused_start_time_mismatch"
        | "executable_path_mismatch";
      readonly reason: string;
    };

/**
 * Pure process fingerprint check comparing an expected `{ pid, startTimeMs, executablePath }`
 * against freshly observed OS process info (validated via `OsProcessInfoSchema`).
 * Catches reused PIDs (different start time or executable path) and exited processes.
 */
export function verifyProcessFingerprint(
  expected: ProcessFingerprint,
  rawObserved: unknown,
): VerifyProcessFingerprintResult {
  const parsed = OsProcessInfoSchema.safeParse(rawObserved);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid_process_info",
      reason: `Malformed OS process info: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    };
  }
  const observed = parsed.data;
  if (!observed.alive) {
    return {
      ok: false,
      code: "process_not_running",
      reason: `Process pid=${expected.pid} is no longer running.`,
    };
  }
  if (observed.pid !== expected.pid) {
    return {
      ok: false,
      code: "pid_mismatch",
      reason: `Observed pid=${observed.pid} does not match expected pid=${expected.pid}.`,
    };
  }
  if (observed.startTimeMs !== expected.startTimeMs) {
    return {
      ok: false,
      code: "pid_reused_start_time_mismatch",
      reason: `PID ${expected.pid} was reused: expected startTimeMs=${expected.startTimeMs}, observed startTimeMs=${observed.startTimeMs}.`,
    };
  }
  if (
    normalizeExecutablePath(observed.executablePath) !==
    normalizeExecutablePath(expected.executablePath)
  ) {
    return {
      ok: false,
      code: "executable_path_mismatch",
      reason: `PID ${expected.pid} executable path changed from '${expected.executablePath}' to '${observed.executablePath}'.`,
    };
  }
  return {
    ok: true,
    fingerprint: {
      pid: observed.pid,
      startTimeMs: observed.startTimeMs,
      executablePath: observed.executablePath,
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Session Process Ownership Registry (Host-Only Spawn Registration)
// ---------------------------------------------------------------------------

export type ProcessActionKind = "close" | "kill";

export type ProcessOwnershipCheckResult =
  | { readonly owned: true; readonly fingerprint: ProcessFingerprint }
  | {
      readonly owned: false;
      readonly code:
        | "invalid_process_info"
        | "process_not_owned_by_session"
        | "process_already_exited"
        | "process_not_running"
        | "pid_mismatch"
        | "pid_reused_start_time_mismatch"
        | "executable_path_mismatch";
      readonly reason: string;
    };

export type ProcessActionAuthorization =
  | {
      readonly allowed: true;
      readonly action: ProcessActionKind;
      readonly fingerprint: ProcessFingerprint;
    }
  | {
      readonly allowed: false;
      readonly action: ProcessActionKind;
      readonly code:
        | "invalid_process_info"
        | "process_not_owned_by_session"
        | "hosted_in_user_process"
        | "process_already_exited"
        | "process_not_running"
        | "pid_mismatch"
        | "pid_reused_start_time_mismatch"
        | "executable_path_mismatch";
      readonly reason: string;
    };

/**
 * Read-only view of session-owned processes passed to policy, drivers, and adapters.
 * Intentionally has NO method to register or adopt external PIDs so neither adapter
 * fields nor tool arguments can inject a user-started process into the owned set.
 */
export interface ProcessOwnershipRegistry {
  readonly isOwned: (rawObservedProcess: unknown) => ProcessOwnershipCheckResult;
  readonly authorizeProcessAction: (
    action: ProcessActionKind,
    rawObservedProcess: unknown,
  ) => ProcessActionAuthorization;
  readonly canCloseWindowProcess: (
    binding: WindowBindingRecord,
    rawObservedProcess: unknown,
    action?: ProcessActionKind,
  ) => ProcessActionAuthorization;
  readonly listOwnedFingerprints: () => readonly ProcessFingerprint[];
  readonly markExited: (pid: number, startTimeMs: number) => boolean;
}

/**
 * Host-only registrar returned alongside the read-only `ProcessOwnershipRegistry`.
 * Only the host process launcher retains this capability when spawning a child process.
 */
export interface HostProcessSpawnRegistrar {
  readonly recordSpawnedProcess: (
    rawSpawnedProcess: unknown,
  ) =>
    | { readonly ok: true; readonly fingerprint: ProcessFingerprint }
    | { readonly ok: false; readonly reason: string };
}

export interface ProcessOwnershipSession {
  readonly registry: ProcessOwnershipRegistry;
  readonly hostRegistrar: HostProcessSpawnRegistrar;
}

interface OwnedProcessEntry {
  readonly fingerprint: ProcessFingerprint;
  exited: boolean;
}

export function createProcessOwnershipSession(): ProcessOwnershipSession {
  // Keyed by `${pid}:${startTimeMs}` so historical exited entries never collide with a new spawn.
  const entriesByPid = new Map<number, OwnedProcessEntry[]>();

  const findEntryForPid = (pid: number, startTimeMs: number): OwnedProcessEntry | undefined => {
    const entries = entriesByPid.get(pid);
    if (!entries) return undefined;
    return entries.find((entry) => entry.fingerprint.startTimeMs === startTimeMs);
  };

  const findActiveEntryByPid = (pid: number): OwnedProcessEntry | undefined => {
    const entries = entriesByPid.get(pid);
    if (!entries) return undefined;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry && !entry.exited) return entry;
    }
    return undefined;
  };

  const hostRegistrar: HostProcessSpawnRegistrar = Object.freeze({
    recordSpawnedProcess(rawSpawnedProcess: unknown) {
      const parsed = OsProcessInfoSchema.safeParse(rawSpawnedProcess);
      if (!parsed.success) {
        return {
          ok: false as const,
          reason: `Cannot record malformed spawned process info: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        };
      }
      const info = parsed.data;
      if (!info.alive) {
        return {
          ok: false as const,
          reason: `Cannot record already-exited process pid=${info.pid} as session-owned.`,
        };
      }
      const fingerprint: ProcessFingerprint = Object.freeze({
        pid: info.pid,
        startTimeMs: info.startTimeMs,
        executablePath: info.executablePath,
      });
      const existing = entriesByPid.get(info.pid) ?? [];
      if (!existing.some((e) => e.fingerprint.startTimeMs === info.startTimeMs)) {
        existing.push({ fingerprint, exited: false });
        entriesByPid.set(info.pid, existing);
      }
      return { ok: true as const, fingerprint };
    },
  });

  const isOwned = (rawObservedProcess: unknown): ProcessOwnershipCheckResult => {
    const parsed = OsProcessInfoSchema.safeParse(rawObservedProcess);
    if (!parsed.success) {
      return {
        owned: false,
        code: "invalid_process_info",
        reason: `Malformed OS process info: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      };
    }
    const observed = parsed.data;
    const pidEntries = entriesByPid.get(observed.pid);
    if (!pidEntries || pidEntries.length === 0) {
      return {
        owned: false,
        code: "process_not_owned_by_session",
        reason: `Process pid=${observed.pid} was not started by this session and cannot be controlled or terminated.`,
      };
    }

    const active = findActiveEntryByPid(observed.pid);
    if (active) {
      const verified = verifyProcessFingerprint(active.fingerprint, observed);
      if (verified.ok) {
        return { owned: true, fingerprint: verified.fingerprint };
      }
      return { owned: false, code: verified.code, reason: verified.reason };
    }

    // All entries for this PID were marked exited: distinguish exact exited entry vs reused PID.
    const exactHistorical = findEntryForPid(observed.pid, observed.startTimeMs);
    if (exactHistorical) {
      return {
        owned: false,
        code: "process_already_exited",
        reason: `Session-owned process pid=${observed.pid} has already exited.`,
      };
    }
    const latest = pidEntries[pidEntries.length - 1];
    return {
      owned: false,
      code: "pid_reused_start_time_mismatch",
      reason: `PID ${observed.pid} was previously owned (startTimeMs=${latest?.fingerprint.startTimeMs ?? "unknown"}) and has been reused (observed startTimeMs=${observed.startTimeMs}).`,
    };
  };

  const authorizeProcessAction = (
    action: ProcessActionKind,
    rawObservedProcess: unknown,
  ): ProcessActionAuthorization => {
    const check = isOwned(rawObservedProcess);
    if (check.owned) {
      return { allowed: true, action, fingerprint: check.fingerprint };
    }
    return {
      allowed: false,
      action,
      code: check.code,
      reason: `Refused '${action}' on process: ${check.reason}`,
    };
  };

  const canCloseWindowProcess = (
    binding: WindowBindingRecord,
    rawObservedProcess: unknown,
    action: ProcessActionKind = "close",
  ): ProcessActionAuthorization => {
    // If our window was hosted inside an existing user process, closing/killing
    // the process is ALWAYS refused (only window-scoped actions are allowed).
    if (!binding.ownedBySessionProcess) {
      return {
        allowed: false,
        action,
        code: "hosted_in_user_process",
        reason: `Window '${binding.windowId}' is hosted inside a pre-existing user process (pid=${binding.owner.pid}); only the bound window is ours and the process is never closed or killed.`,
      };
    }
    const fingerprintMatch = verifyProcessFingerprint(binding.owner, rawObservedProcess);
    if (!fingerprintMatch.ok) {
      return {
        allowed: false,
        action,
        code: fingerprintMatch.code,
        reason: `Refused '${action}' for bound window '${binding.windowId}': ${fingerprintMatch.reason}`,
      };
    }
    return authorizeProcessAction(action, rawObservedProcess);
  };

  const registry: ProcessOwnershipRegistry = Object.freeze({
    isOwned,
    authorizeProcessAction,
    canCloseWindowProcess,
    listOwnedFingerprints() {
      const result: ProcessFingerprint[] = [];
      for (const entries of entriesByPid.values()) {
        for (const entry of entries) {
          if (!entry.exited) {
            result.push(entry.fingerprint);
          }
        }
      }
      return Object.freeze(result);
    },
    markExited(pid: number, startTimeMs: number): boolean {
      const entry = findEntryForPid(pid, startTimeMs);
      if (!entry || entry.exited) return false;
      entry.exited = true;
      return true;
    },
  });

  return Object.freeze({ registry, hostRegistrar });
}

// ---------------------------------------------------------------------------
// 7. Exact Window Binding Record & Per-Window Handle/Baseline Isolation
// ---------------------------------------------------------------------------

export interface WindowTitleSelector {
  readonly title: string;
  readonly matchMode?: "exact" | "contains";
  readonly executablePathPattern?: string;
}

export interface WindowCandidateSummary {
  readonly windowId: string;
  readonly title: string;
  readonly normalizedTitle: string;
  readonly pid: number;
  readonly executablePath: string;
}

export interface WindowElementHandle {
  readonly handleId: string;
  readonly windowId: string;
  readonly role: string;
  readonly name: string;
  readonly treeBaselineDigest: Sha384Digest;
}

export interface WindowBindingRecord {
  readonly windowId: string;
  readonly boundTitle: string;
  readonly normalizedTitle: string;
  readonly owner: ProcessFingerprint;
  readonly ownedBySessionProcess: boolean;
  readonly boundAtMs: number;
  readonly treeBaselineDigest: Sha384Digest | null;
  readonly elementHandles: Readonly<Record<string, WindowElementHandle>>;
}

export type BindWindowResult =
  | { readonly ok: true; readonly binding: WindowBindingRecord }
  | {
      readonly ok: false;
      readonly code: "invalid_window_list" | "invalid_selector" | "window_not_found" | "ambiguous_window";
      readonly normalizedQuery: string;
      readonly candidates: readonly WindowCandidateSummary[];
      readonly reason: string;
    };

export interface BindWindowOptions {
  readonly processRegistry?: ProcessOwnershipRegistry;
  readonly boundAtMs?: number;
  readonly initialTreeBaselineDigest?: Sha384Digest | null;
}

/**
 * Binds to an OS window by normalised title.
 * - Validates raw OS window list ONCE at the boundary via `OsWindowListSchema`.
 * - Requires EXACTLY ONE matching open window.
 * - Refuses 0 matches (`window_not_found`) and >1 matches (`ambiguous_window`,
 *   returning every matching candidate).
 * - Computes `ownedBySessionProcess` exclusively from `processRegistry` (never
 *   from tool args or adapter metadata).
 */
export function bindWindowByTitle(
  rawWindows: unknown,
  selector: WindowTitleSelector,
  options: BindWindowOptions = {},
): BindWindowResult {
  const normalizedQuery = normalizeWindowTitle(selector.title);
  if (normalizedQuery.length === 0) {
    return {
      ok: false,
      code: "invalid_selector",
      normalizedQuery,
      candidates: [],
      reason: "Window title selector is empty after normalisation.",
    };
  }

  const parsed = OsWindowListSchema.safeParse(rawWindows);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid_window_list",
      normalizedQuery,
      candidates: [],
      reason: `Malformed OS window list: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    };
  }

  const matchMode = selector.matchMode ?? "exact";
  const matched: OsWindowInfo[] = [];

  for (const win of parsed.data) {
    if (!win.isOpen) continue;
    if (
      selector.executablePathPattern &&
      !matchesExecutablePathPattern(selector.executablePathPattern, win.executablePath)
    ) {
      continue;
    }
    const normalizedTitle = normalizeWindowTitle(win.title);
    const isMatch =
      matchMode === "exact"
        ? normalizedTitle === normalizedQuery
        : normalizedTitle.includes(normalizedQuery);
    if (isMatch) {
      matched.push(win);
    }
  }

  if (matched.length === 0) {
    return {
      ok: false,
      code: "window_not_found",
      normalizedQuery,
      candidates: [],
      reason: `No open window matched normalised title '${normalizedQuery}'.`,
    };
  }

  if (matched.length > 1) {
    const candidates: WindowCandidateSummary[] = matched.map((win) => ({
      windowId: win.windowId,
      title: win.title,
      normalizedTitle: normalizeWindowTitle(win.title),
      pid: win.pid,
      executablePath: win.executablePath,
    }));
    return {
      ok: false,
      code: "ambiguous_window",
      normalizedQuery,
      candidates,
      reason: `Ambiguous window selector '${normalizedQuery}' matched ${candidates.length} open windows; refusing to guess.`,
    };
  }

  const target = matched[0];
  if (!target) {
    return {
      ok: false,
      code: "window_not_found",
      normalizedQuery,
      candidates: [],
      reason: `No open window matched normalised title '${normalizedQuery}'.`,
    };
  }

  const owner: ProcessFingerprint = Object.freeze({
    pid: target.pid,
    startTimeMs: target.processStartTimeMs,
    executablePath: target.executablePath,
  });

  const ownedBySessionProcess = options.processRegistry
    ? options.processRegistry.isOwned({
        pid: owner.pid,
        startTimeMs: owner.startTimeMs,
        executablePath: owner.executablePath,
        alive: true,
      }).owned
    : false;

  const binding: WindowBindingRecord = Object.freeze({
    windowId: target.windowId,
    boundTitle: target.title,
    normalizedTitle: normalizeWindowTitle(target.title),
    owner,
    ownedBySessionProcess,
    boundAtMs: options.boundAtMs ?? 0,
    treeBaselineDigest: options.initialTreeBaselineDigest ?? null,
    elementHandles: Object.freeze({}),
  });

  return { ok: true, binding };
}

export type CheckWindowBindingResult =
  | {
      readonly ok: true;
      readonly binding: WindowBindingRecord;
      readonly observedWindow: OsWindowInfo;
    }
  | {
      readonly ok: false;
      readonly code: "invalid_window_list" | "window_not_found" | "window_owner_changed";
      /** Uniform driver action refusal code (`window_not_found` for closed or owner-changed). */
      readonly actionRefusalCode: "invalid_window_list" | "window_not_found";
      readonly windowId: string;
      readonly reason: string;
    };

/**
 * Re-verifies a bound window against a fresh OS window snapshot before any action.
 * - Matches ONLY by exact `binding.windowId`; NEVER falls through to a sibling
 *   window (even one with the same PID or identical title).
 * - Fails closed if the window is closed/missing (`window_not_found`) or if its
 *   owning process (`pid`, `startTimeMs`, or `executablePath`) changed
 *   (`window_owner_changed`, with `actionRefusalCode: "window_not_found"`).
 */
export function checkWindowBinding(
  binding: WindowBindingRecord,
  rawCurrentWindows: unknown,
): CheckWindowBindingResult {
  const parsed = OsWindowListSchema.safeParse(rawCurrentWindows);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid_window_list",
      actionRefusalCode: "invalid_window_list",
      windowId: binding.windowId,
      reason: `Malformed OS window list: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    };
  }

  const found = parsed.data.find((win) => win.windowId === binding.windowId);
  if (!found || !found.isOpen) {
    return {
      ok: false,
      code: "window_not_found",
      actionRefusalCode: "window_not_found",
      windowId: binding.windowId,
      reason: `Bound window '${binding.windowId}' is closed or missing; refusing to redirect to any sibling window.`,
    };
  }

  const ownerCheck = verifyProcessFingerprint(binding.owner, {
    pid: found.pid,
    startTimeMs: found.processStartTimeMs,
    executablePath: found.executablePath,
    alive: true,
  });

  if (!ownerCheck.ok) {
    return {
      ok: false,
      code: "window_owner_changed",
      actionRefusalCode: "window_not_found",
      windowId: binding.windowId,
      reason: `Bound window '${binding.windowId}' changed owning process (${ownerCheck.reason}); failing closed.`,
    };
  }

  return { ok: true, binding, observedWindow: found };
}

/**
 * Records a per-window accessibility tree baseline digest and replaces that
 * window's element handles with freshly observed handles bound strictly to `binding.windowId`.
 */
export function withWindowTreeBaseline(
  binding: WindowBindingRecord,
  treeBaselineDigest: Sha384Digest,
  handles: ReadonlyArray<{ readonly handleId: string; readonly role: string; readonly name: string }>,
): WindowBindingRecord {
  const parsedDigest = Sha384DigestSchema.parse(treeBaselineDigest);
  const nextHandles: Record<string, WindowElementHandle> = {};
  for (const h of handles) {
    nextHandles[h.handleId] = Object.freeze({
      handleId: h.handleId,
      windowId: binding.windowId,
      role: h.role,
      name: h.name,
      treeBaselineDigest: parsedDigest,
    });
  }
  return Object.freeze({
    ...binding,
    treeBaselineDigest: parsedDigest,
    elementHandles: Object.freeze(nextHandles),
  });
}

export type ResolveWindowHandleResult =
  | { readonly ok: true; readonly handle: WindowElementHandle }
  | {
      readonly ok: false;
      readonly code: "handle_not_found" | "handle_window_mismatch" | "handle_stale_baseline";
      readonly reason: string;
    };

/**
 * Resolves a per-window element handle only if it belongs to `binding.windowId`
 * and matches the window's current `treeBaselineDigest`.
 */
export function resolveWindowElementHandle(
  binding: WindowBindingRecord,
  handleId: string,
): ResolveWindowHandleResult {
  const handle = binding.elementHandles[handleId];
  if (!handle) {
    return {
      ok: false,
      code: "handle_not_found",
      reason: `Element handle '${handleId}' does not exist in bound window '${binding.windowId}'.`,
    };
  }
  if (handle.windowId !== binding.windowId) {
    return {
      ok: false,
      code: "handle_window_mismatch",
      reason: `Element handle '${handleId}' belongs to window '${handle.windowId}', not '${binding.windowId}'.`,
    };
  }
  if (
    binding.treeBaselineDigest === null ||
    !timingSafeEqualSha384(binding.treeBaselineDigest, handle.treeBaselineDigest)
  ) {
    return {
      ok: false,
      code: "handle_stale_baseline",
      reason: `Element handle '${handleId}' does not match bound window '${binding.windowId}' current tree baseline.`,
    };
  }
  return { ok: true, handle };
}

// ---------------------------------------------------------------------------
// 8. Dry-Run Precondition Evaluator & Route Planner (Read-Only, Zero Launch)
// ---------------------------------------------------------------------------

export interface FileProbeResult {
  readonly exists: boolean;
  readonly isFile?: boolean;
  readonly sizeBytes?: number;
  readonly mtimeMs?: number;
  readonly error?: string;
}

export interface AppInstalledProbeResult {
  readonly installed: boolean;
  readonly version?: string;
  readonly executablePath?: string;
  readonly sha384?: string;
  readonly error?: string;
}

export interface RouteAvailabilityProbe {
  readonly available: boolean;
  readonly reason?: string;
}

export interface DryRunProbes {
  readonly fileExists: (filePath: string) => FileProbeResult;
  readonly appInstalled: (query: {
    readonly appId: string;
    readonly pathPattern?: string;
  }) => AppInstalledProbeResult;
  /** Optional open file paths currently held by other processes/documents. */
  readonly openFilePaths?: () => readonly string[];
  /** Optional OS window snapshot (validated via `OsWindowListSchema` at boundary). */
  readonly windows?: () => unknown;
  /** Optional per-route host capability probe. */
  readonly routeAvailability?: Partial<Record<AdapterRouteKind, RouteAvailabilityProbe>>;
}

export interface DryRunContext {
  readonly variables: Readonly<Record<string, string>>;
  readonly nowMs: number;
  readonly probes: DryRunProbes;
}

export interface PreconditionEvaluationResult {
  readonly id: string;
  readonly kind: AdapterPrecondition["kind"];
  readonly required: boolean;
  readonly passed: boolean;
  readonly reason: string;
}

export interface SkippedRouteRecord {
  readonly kind: AdapterRouteKind;
  readonly routeId: string;
  readonly reason: string;
}

export interface SelectedRoutePlan {
  readonly kind: AdapterRouteKind;
  readonly routeId: string;
  readonly resolvedArgv?: readonly string[];
  readonly resolvedExecutablePath?: string;
  readonly format?: string;
  readonly normalizedWindowTitlePattern?: string;
}

export interface DryRunPlanResult {
  readonly status: "ready" | "blocked" | "refused" | "no_route_available";
  readonly refusalCode:
    | null
    | "SIDE_EFFECTS_REFUSED"
    | "PRECONDITION_FAILED"
    | "EXECUTABLE_DIGEST_MISMATCH"
    | "EXECUTABLE_PATH_NOT_ALLOWED"
    | "CLI_DIRECT_MODEL_WRITE_FORBIDDEN"
    | "NO_ROUTE_AVAILABLE";
  readonly adapterId: string;
  readonly launchedProcess: false;
  readonly policyDecision: SideEffectsPolicyDecision;
  readonly openReadOnlyMode: OpenReadOnlyMode;
  readonly preconditionResults: readonly PreconditionEvaluationResult[];
  readonly chosenRoute: SelectedRoutePlan | null;
  readonly skippedRoutes: readonly SkippedRouteRecord[];
  readonly summary: string;
}

function versionMatchesAllowed(installedVersion: string, allowedVersions: readonly string[]): boolean {
  const normalized = installedVersion.trim();
  if (normalized.length === 0) return false;
  for (const allowed of allowedVersions) {
    const trimmed = allowed.trim();
    if (trimmed === normalized) return true;
    if (trimmed.endsWith(".*")) {
      const prefix = trimmed.slice(0, -1); // keeps trailing dot, e.g. "1.0."
      if (normalized.startsWith(prefix)) return true;
    } else if (trimmed.endsWith(".x")) {
      const prefix = trimmed.slice(0, -1);
      if (normalized.startsWith(prefix)) return true;
    }
  }
  return false;
}

function evaluatePrecondition(
  precondition: AdapterPrecondition,
  index: number,
  adapter: AppAdapter,
  context: DryRunContext,
): PreconditionEvaluationResult {
  const id = precondition.id ?? `${precondition.kind}#${index + 1}`;
  const required = precondition.required;

  if (precondition.kind === "file_exists") {
    const resolved = renderSafeTemplate(precondition.pathTemplate, context.variables);
    if (!resolved.ok) {
      return { id, kind: precondition.kind, required, passed: false, reason: resolved.reason };
    }
    const probe = context.probes.fileExists(resolved.value);
    if (probe.error) {
      return {
        id,
        kind: precondition.kind,
        required,
        passed: false,
        reason: `File probe failed for '${resolved.value}': ${probe.error}`,
      };
    }
    if (!probe.exists || probe.isFile === false) {
      return {
        id,
        kind: precondition.kind,
        required,
        passed: false,
        reason: `Required file '${resolved.value}' does not exist.`,
      };
    }
    return {
      id,
      kind: precondition.kind,
      required,
      passed: true,
      reason: `File '${resolved.value}' exists.`,
    };
  }

  if (precondition.kind === "app_installed") {
    const appId = precondition.appId ?? adapter.appId;
    const pathPattern = precondition.executablePathPattern ?? adapter.executable.pathPattern;
    const probe = context.probes.appInstalled({ appId, pathPattern });
    if (probe.error) {
      return {
        id,
        kind: precondition.kind,
        required,
        passed: false,
        reason: `App installation probe failed for '${appId}': ${probe.error}`,
      };
    }
    if (!probe.installed) {
      return {
        id,
        kind: precondition.kind,
        required,
        passed: false,
        reason: `App '${appId}' is not installed.`,
      };
    }
    if (!probe.version || !versionMatchesAllowed(probe.version, precondition.allowedVersions)) {
      return {
        id,
        kind: precondition.kind,
        required,
        passed: false,
        reason: `App '${appId}' version '${probe.version ?? "unknown"}' is not in allowed versions [${precondition.allowedVersions.join(", ")}].`,
      };
    }
    return {
      id,
      kind: precondition.kind,
      required,
      passed: true,
      reason: `App '${appId}' version '${probe.version}' matches allowed versions.`,
    };
  }

  // precondition.kind === "no_other_copy_open"
  const resolved = renderSafeTemplate(precondition.pathTemplate, context.variables);
  if (!resolved.ok) {
    return { id, kind: precondition.kind, required, passed: false, reason: resolved.reason };
  }
  const targetPathNorm = normalizeExecutablePath(resolved.value);
  const targetBaseNorm = normalizeWindowTitle(path.basename(resolved.value));

  const openPaths = context.probes.openFilePaths ? context.probes.openFilePaths() : [];
  for (const openPath of openPaths) {
    if (precondition.matchBy === "path") {
      if (normalizeExecutablePath(openPath) === targetPathNorm) {
        return {
          id,
          kind: precondition.kind,
          required,
          passed: false,
          reason: `Another copy of '${resolved.value}' is already open ('${openPath}').`,
        };
      }
    } else if (normalizeWindowTitle(path.basename(openPath)) === targetBaseNorm) {
      return {
        id,
        kind: precondition.kind,
        required,
        passed: false,
        reason: `Another copy of '${path.basename(resolved.value)}' is already open ('${openPath}').`,
      };
    }
  }

  if (context.probes.windows) {
    const rawWindows = context.probes.windows();
    const parsedWindows = OsWindowListSchema.safeParse(rawWindows);
    if (!parsedWindows.success) {
      return {
        id,
        kind: precondition.kind,
        required,
        passed: false,
        reason: `Window list probe returned malformed data; failing closed.`,
      };
    }
    for (const win of parsedWindows.data) {
      if (!win.isOpen) continue;
      if (normalizeWindowTitle(win.title).includes(targetBaseNorm)) {
        return {
          id,
          kind: precondition.kind,
          required,
          passed: false,
          reason: `Another window '${win.title}' (windowId=${win.windowId}, pid=${win.pid}) already has '${path.basename(resolved.value)}' open.`,
        };
      }
    }
  }

  return {
    id,
    kind: precondition.kind,
    required,
    passed: true,
    reason: `No other open copy of '${resolved.value}' detected.`,
  };
}

/**
 * Pure, read-only dry-run planner for an app adapter.
 * Evaluates side-effects policy, verifies preconditions via injected probes,
 * and selects the first available route in strict `cli -> file -> screen` order
 * without ever launching an OS process.
 */
export function planAdapterDryRun(
  adapter: AppAdapter,
  context: DryRunContext,
): DryRunPlanResult {
  const policyDecision = evaluateSideEffectsPolicy(adapter.side_effects);

  if (policyDecision.action === "refuse") {
    return {
      status: "refused",
      refusalCode: "SIDE_EFFECTS_REFUSED",
      adapterId: adapter.id,
      launchedProcess: false,
      policyDecision,
      openReadOnlyMode: adapter.open_read_only.mode,
      preconditionResults: [],
      chosenRoute: null,
      skippedRoutes: [],
      summary: `Dry-run refused for '${adapter.id}': ${policyDecision.reason}`,
    };
  }

  const preconditionResults: PreconditionEvaluationResult[] = adapter.preconditions.map(
    (precondition, index) => evaluatePrecondition(precondition, index, adapter, context),
  );

  const failedRequired = preconditionResults.filter((r) => r.required && !r.passed);
  if (failedRequired.length > 0) {
    const reasons = failedRequired.map((r) => `${r.id}: ${r.reason}`).join("; ");
    return {
      status: "blocked",
      refusalCode: "PRECONDITION_FAILED",
      adapterId: adapter.id,
      launchedProcess: false,
      policyDecision,
      openReadOnlyMode: adapter.open_read_only.mode,
      preconditionResults,
      chosenRoute: null,
      skippedRoutes: [],
      summary: `Dry-run blocked for '${adapter.id}' before starting anything: ${reasons}`,
    };
  }

  // Always evaluate routes in canonical preference order: cli -> file -> screen.
  const routesByKind = new Map<AdapterRouteKind, AdapterRoute>();
  for (const route of adapter.routes) {
    routesByKind.set(route.kind, route);
  }

  const skippedRoutes: SkippedRouteRecord[] = [];
  let chosenRoute: SelectedRoutePlan | null = null;

  for (const kind of ROUTE_PREFERENCE_ORDER) {
    const route = routesByKind.get(kind);
    if (!route) {
      skippedRoutes.push({
        kind,
        routeId: `${kind}:undeclared`,
        reason: `Adapter does not declare a '${kind}' route.`,
      });
      continue;
    }

    const routeId = route.id ?? kind;
    const hostAvailability = context.probes.routeAvailability?.[kind];
    if (hostAvailability && !hostAvailability.available) {
      skippedRoutes.push({
        kind,
        routeId,
        reason: hostAvailability.reason ?? `Route '${kind}' is unavailable on this host.`,
      });
      continue;
    }

    if (route.kind === "cli") {
      const execSpec = route.executable ?? adapter.executable;
      const renderedArgv = renderSafeArgv(
        [...execSpec.argsTemplate, ...route.argsTemplate],
        context.variables,
      );
      if (!renderedArgv.ok) {
        skippedRoutes.push({ kind, routeId, reason: renderedArgv.reason });
        continue;
      }

      const directWriteErr = detectDirectMutinyModelWrite([
        execSpec.pathPattern,
        ...renderedArgv.argv,
      ]);
      if (directWriteErr) {
        return {
          status: "refused",
          refusalCode: "CLI_DIRECT_MODEL_WRITE_FORBIDDEN",
          adapterId: adapter.id,
          launchedProcess: false,
          policyDecision,
          openReadOnlyMode: adapter.open_read_only.mode,
          preconditionResults,
          chosenRoute: null,
          skippedRoutes,
          summary: `Dry-run refused for '${adapter.id}': ${directWriteErr}`,
        };
      }

      const appProbe = context.probes.appInstalled({
        appId: adapter.appId,
        pathPattern: execSpec.pathPattern,
      });
      if (!appProbe.installed || !appProbe.executablePath) {
        skippedRoutes.push({
          kind,
          routeId,
          reason: appProbe.error ?? `CLI executable matching '${execSpec.pathPattern}' is not available.`,
        });
        continue;
      }
      if (!matchesExecutablePathPattern(execSpec.pathPattern, appProbe.executablePath)) {
        return {
          status: "refused",
          refusalCode: "EXECUTABLE_PATH_NOT_ALLOWED",
          adapterId: adapter.id,
          launchedProcess: false,
          policyDecision,
          openReadOnlyMode: adapter.open_read_only.mode,
          preconditionResults,
          chosenRoute: null,
          skippedRoutes,
          summary: `Dry-run refused for '${adapter.id}': observed executable '${appProbe.executablePath}' does not match allow-listed pattern '${execSpec.pathPattern}'.`,
        };
      }
      if (!appProbe.sha384 || !timingSafeEqualSha384(execSpec.sha384, appProbe.sha384)) {
        return {
          status: "refused",
          refusalCode: "EXECUTABLE_DIGEST_MISMATCH",
          adapterId: adapter.id,
          launchedProcess: false,
          policyDecision,
          openReadOnlyMode: adapter.open_read_only.mode,
          preconditionResults,
          chosenRoute: null,
          skippedRoutes,
          summary: `Dry-run refused for '${adapter.id}': executable '${appProbe.executablePath}' sha384 digest does not match pinned adapter digest.`,
        };
      }

      chosenRoute = {
        kind: "cli",
        routeId,
        resolvedExecutablePath: appProbe.executablePath,
        resolvedArgv: renderedArgv.argv,
      };
      break;
    }

    if (route.kind === "file") {
      chosenRoute = {
        kind: "file",
        routeId,
        format: route.format,
      };
      break;
    }

    // route.kind === "screen"
    const renderedPattern = renderSafeTemplate(route.windowTitlePattern, context.variables);
    if (!renderedPattern.ok) {
      skippedRoutes.push({ kind, routeId, reason: renderedPattern.reason });
      continue;
    }
    chosenRoute = {
      kind: "screen",
      routeId,
      normalizedWindowTitlePattern: normalizeWindowTitle(renderedPattern.value),
    };
    break;
  }

  if (!chosenRoute) {
    return {
      status: "no_route_available",
      refusalCode: "NO_ROUTE_AVAILABLE",
      adapterId: adapter.id,
      launchedProcess: false,
      policyDecision,
      openReadOnlyMode: adapter.open_read_only.mode,
      preconditionResults,
      chosenRoute: null,
      skippedRoutes,
      summary: `Dry-run found no available route for '${adapter.id}'.`,
    };
  }

  const skippedSummary =
    skippedRoutes.length > 0
      ? ` (skipped: ${skippedRoutes.map((s) => `${s.kind}: ${s.reason}`).join("; ")})`
      : "";
  return {
    status: "ready",
    refusalCode: null,
    adapterId: adapter.id,
    launchedProcess: false,
    policyDecision,
    openReadOnlyMode: adapter.open_read_only.mode,
    preconditionResults,
    chosenRoute,
    skippedRoutes,
    summary: `Dry-run ready for '${adapter.id}': selected '${chosenRoute.kind}' route (${chosenRoute.routeId}), policy=${policyDecision.action}, open_read_only=${adapter.open_read_only.mode}${skippedSummary}.`,
  };
}

/** Human-readable multi-line dry-run report suitable for CLI output. */
export function formatDryRunReport(plan: DryRunPlanResult): string {
  const lines: string[] = [
    `Adapter: ${plan.adapterId}`,
    `Status: ${plan.status}${plan.refusalCode ? ` (${plan.refusalCode})` : ""}`,
    `Policy: ${plan.policyDecision.action} — ${plan.policyDecision.reason}`,
    `Read-only mode: ${plan.openReadOnlyMode}`,
    `Chosen route: ${plan.chosenRoute ? `${plan.chosenRoute.kind} (${plan.chosenRoute.routeId})` : "none"}`,
    `Launched process: false (dry-run)`,
  ];
  if (plan.preconditionResults.length > 0) {
    lines.push("Preconditions:");
    for (const pre of plan.preconditionResults) {
      lines.push(`  - [${pre.passed ? "PASS" : "FAIL"}] ${pre.id} (${pre.kind}): ${pre.reason}`);
    }
  }
  if (plan.skippedRoutes.length > 0) {
    lines.push("Skipped routes:");
    for (const skipped of plan.skippedRoutes) {
      lines.push(`  - ${skipped.kind} (${skipped.routeId}): ${skipped.reason}`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// 9. Outside-the-App Postcondition Verifier (UI Toasts Recorded Only)
// ---------------------------------------------------------------------------

export type FormatParseCheck = (
  bytes: Uint8Array,
  filePath: string,
) => { readonly ok: boolean; readonly reason?: string };

export interface PostconditionProbes {
  readonly statFile: (filePath: string) => FileProbeResult;
  readonly readFileBytes: (
    filePath: string,
  ) => { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly error: string };
  readonly parsers?: Readonly<Record<string, FormatParseCheck>>;
}

export interface PostconditionCheckContext {
  readonly runStartMs: number;
  readonly variables: Readonly<Record<string, string>>;
  readonly probes: PostconditionProbes;
  /** App UI toasts or stdout messages — recorded ONLY for diagnostics, NEVER counted as proof. */
  readonly appMessages?: readonly string[];
}

export interface PostconditionCheckItemResult {
  readonly kind: AdapterPostcondition["kind"];
  readonly outputName: string;
  readonly resolvedPath: string | null;
  readonly passed: boolean;
  readonly reason: string;
}

export interface PostconditionVerificationResult {
  readonly passed: boolean;
  readonly results: readonly PostconditionCheckItemResult[];
  readonly recordedAppMessages: readonly string[];
  readonly appMessagesCountedAsProof: false;
  readonly summary: string;
}

function defaultIfcStepParse(bytes: Uint8Array): { readonly ok: boolean; readonly reason?: string } {
  const text = Buffer.from(bytes).toString("utf8");
  const hasIsoHeader = /ISO-10303-21\s*;/i.test(text);
  const hasHeaderSection = /\bHEADER\s*;/i.test(text);
  const hasFileSchema = /\bFILE_SCHEMA\s*\(/i.test(text);
  const hasDataSection = /\bDATA\s*;/i.test(text);
  const hasEnd = /END-ISO-10303-21\s*;/i.test(text);
  if (hasIsoHeader && hasHeaderSection && hasFileSchema && hasDataSection && hasEnd) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: "File does not contain a complete ISO-10303-21 IFC STEP envelope (ISO-10303-21 / HEADER / FILE_SCHEMA / DATA / END-ISO-10303-21).",
  };
}

function defaultJsonParse(bytes: Uint8Array): { readonly ok: boolean; readonly reason?: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
    if (parsed === null || typeof parsed !== "object") {
      return { ok: false, reason: "JSON output root must be an object or array." };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: `JSON parse failed: ${err instanceof Error ? err.message : "invalid JSON"}`,
    };
  }
}

function defaultCsvParse(bytes: Uint8Array): { readonly ok: boolean; readonly reason?: string } {
  const text = Buffer.from(bytes).toString("utf8").trim();
  if (text.length === 0) return { ok: false, reason: "CSV output is empty." };
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return { ok: false, reason: "CSV output must contain at least a header row and one data row." };
  }
  return { ok: true };
}

const BUILTIN_FORMAT_PARSERS: Readonly<Record<string, FormatParseCheck>> = Object.freeze({
  ifc: (bytes) => defaultIfcStepParse(bytes),
  ifc4: (bytes) => defaultIfcStepParse(bytes),
  "ifc2x3": (bytes) => defaultIfcStepParse(bytes),
  json: (bytes) => defaultJsonParse(bytes),
  csv: (bytes) => defaultCsvParse(bytes),
});

/**
 * Verifies every declared postcondition strictly from outside the application.
 * Any `appMessages` (e.g. UI "Exported!" toasts) are preserved in
 * `recordedAppMessages` for diagnostics and NEVER counted toward passing.
 */
export function verifyAdapterPostconditions(
  adapter: AppAdapter,
  context: PostconditionCheckContext,
): PostconditionVerificationResult {
  const recordedAppMessages = Object.freeze(
    (context.appMessages ?? []).map((msg) => msg.slice(0, 500)),
  );
  const outputsByName = new Map<string, AdapterOutput>();
  for (const output of adapter.outputs) {
    outputsByName.set(output.name, output);
  }

  const results: PostconditionCheckItemResult[] = [];

  for (const post of adapter.postconditions) {
    const output = outputsByName.get(post.outputName);
    if (!output) {
      results.push({
        kind: post.kind,
        outputName: post.outputName,
        resolvedPath: null,
        passed: false,
        reason: `Output '${post.outputName}' is not declared in adapter outputs.`,
      });
      continue;
    }

    const resolved = renderSafeTemplate(output.pathTemplate, context.variables);
    if (!resolved.ok) {
      results.push({
        kind: post.kind,
        outputName: post.outputName,
        resolvedPath: null,
        passed: false,
        reason: resolved.reason,
      });
      continue;
    }

    const filePath = resolved.value;

    if (post.kind === "output_exists") {
      const stat = context.probes.statFile(filePath);
      if (stat.error || !stat.exists || stat.isFile === false) {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: false,
          reason: stat.error ?? `Expected output file '${filePath}' does not exist.`,
        });
      } else {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: true,
          reason: `Output file '${filePath}' exists.`,
        });
      }
      continue;
    }

    if (post.kind === "newer_than_run_start") {
      const stat = context.probes.statFile(filePath);
      if (stat.error || !stat.exists || stat.isFile === false) {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: false,
          reason: stat.error ?? `Cannot check mtime: output file '${filePath}' does not exist.`,
        });
      } else if (typeof stat.mtimeMs !== "number" || !Number.isFinite(stat.mtimeMs)) {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: false,
          reason: `Output file '${filePath}' has unknown modification time; failing closed.`,
        });
      } else {
        const threshold = context.runStartMs + post.minSkewMs;
        if (stat.mtimeMs <= threshold) {
          results.push({
            kind: post.kind,
            outputName: post.outputName,
            resolvedPath: filePath,
            passed: false,
            reason: `Output file '${filePath}' is stale (mtimeMs=${stat.mtimeMs} <= threshold=${threshold}).`,
          });
        } else {
          results.push({
            kind: post.kind,
            outputName: post.outputName,
            resolvedPath: filePath,
            passed: true,
            reason: `Output file '${filePath}' is newer than run start (mtimeMs=${stat.mtimeMs} > ${threshold}).`,
          });
        }
      }
      continue;
    }

    if (post.kind === "min_size_bytes") {
      const stat = context.probes.statFile(filePath);
      if (stat.error || !stat.exists || stat.isFile === false) {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: false,
          reason: stat.error ?? `Cannot check size: output file '${filePath}' does not exist.`,
        });
      } else if (typeof stat.sizeBytes !== "number" || !Number.isFinite(stat.sizeBytes)) {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: false,
          reason: `Output file '${filePath}' has unknown byte size; failing closed.`,
        });
      } else if (stat.sizeBytes < post.minBytes) {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: false,
          reason: `Output file '${filePath}' is too small (${stat.sizeBytes} bytes < minimum ${post.minBytes} bytes).`,
        });
      } else {
        results.push({
          kind: post.kind,
          outputName: post.outputName,
          resolvedPath: filePath,
          passed: true,
          reason: `Output file '${filePath}' meets minimum size (${stat.sizeBytes} >= ${post.minBytes} bytes).`,
        });
      }
      continue;
    }

    // post.kind === "format_parse"
    const formatKey = post.format.toLowerCase();
    const parser = context.probes.parsers?.[formatKey] ?? BUILTIN_FORMAT_PARSERS[formatKey];
    if (!parser) {
      results.push({
        kind: post.kind,
        outputName: post.outputName,
        resolvedPath: filePath,
        passed: false,
        reason: `No format parser registered for '${post.format}'; failing closed.`,
      });
      continue;
    }
    const read = context.probes.readFileBytes(filePath);
    if (!read.ok) {
      results.push({
        kind: post.kind,
        outputName: post.outputName,
        resolvedPath: filePath,
        passed: false,
        reason: `Failed to read output file '${filePath}' for '${post.format}' parse: ${read.error}`,
      });
      continue;
    }
    const parsedCheck = parser(read.bytes, filePath);
    results.push({
      kind: post.kind,
      outputName: post.outputName,
      resolvedPath: filePath,
      passed: parsedCheck.ok,
      reason: parsedCheck.ok
        ? `Output file '${filePath}' parsed cleanly as '${post.format}'.`
        : parsedCheck.reason ?? `Output file '${filePath}' failed '${post.format}' parse check.`,
    });
  }

  const passed = results.length > 0 && results.every((r) => r.passed);
  const failedCount = results.filter((r) => !r.passed).length;

  return {
    passed,
    results,
    recordedAppMessages,
    appMessagesCountedAsProof: false,
    summary: passed
      ? `All ${results.length} external postcondition(s) passed.`
      : `${failedCount} of ${results.length} external postcondition(s) failed (app UI messages are never counted as proof).`,
  };
}
