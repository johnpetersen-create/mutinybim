// SPDX-License-Identifier: Apache-2.0
/**
 * Read-only MutinyBench grounding report & ladder demo CLI (#3528).
 *
 * Usage:
 *   node --import tsx tools/ui/desktop-grounding-cli.ts --trace <file.jsonl> [--min-semantic-share <0..1>] [--format json|text]
 *   node --import tsx tools/ui/desktop-grounding-cli.ts --demo [--min-semantic-share <0..1>] [--format json|text]
 *
 * Exits 0 on pass, 1 on regression (semanticShare < minSemanticShare),
 * parse/validation failure, or invalid CLI flags.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  parseGroundingTraceJsonl,
  summarizeGroundingSources,
  type GroundingSourceSummary,
  type GroundingTraceEntry,
  type GroundingTraceParseError,
} from "./grounding-source";
import {
  createFixtureLocalOcrAdapter,
  type OcrLineBox,
} from "./local-ocr-adapter";
import {
  resolveDesktopTarget,
  type ProbePointResult,
  type UiaNode,
} from "./desktop-grounding-ladder";

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly readFile?: ((filePath: string) => string) | undefined;
}

export interface GroundingCliReport {
  readonly ok: boolean;
  readonly mode: "trace" | "demo";
  readonly status: "pass" | "regression" | "indeterminate" | "invalid_trace";
  readonly tracePath?: string | undefined;
  readonly summary?: GroundingSourceSummary | undefined;
  readonly parseErrors?: readonly GroundingTraceParseError[] | undefined;
  readonly demoEntries?: readonly GroundingTraceEntry[] | undefined;
  readonly demoPointProbe?: ProbePointResult | undefined;
}

const USAGE_TEXT = [
  "Usage:",
  "  desktop-grounding-cli --trace <path.jsonl> [--min-semantic-share <0..1>] [--format json|text]",
  "  desktop-grounding-cli --demo [--min-semantic-share <0..1>] [--format json|text]",
  "",
  "Options:",
  "  --trace <path>               Read-only grounding JSONL trace file to report",
  "  --demo                       Run self-contained 4-rung ladder & point-probe demo (no writes)",
  "  --min-semantic-share <0..1>  MutinyBench regression threshold; exits 1 when semanticShare < threshold",
  "  --format <json|text>         Output format (default: json)",
  "  --help, -h                   Show this help text",
].join("\n");

interface ParsedCliArgs {
  readonly mode: "help" | "trace" | "demo";
  readonly tracePath?: string | undefined;
  readonly minSemanticShare?: number | undefined;
  readonly format: "json" | "text";
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let mode: "help" | "trace" | "demo" | undefined;
  let tracePath: string | undefined;
  let minSemanticShare: number | undefined;
  let format: "json" | "text" = "json";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (arg === "--help" || arg === "-h") {
      return { mode: "help", format };
    }
    if (arg === "--demo") {
      mode = "demo";
      continue;
    }
    if (arg === "--trace") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new Error("--trace requires a file path argument.");
      }
      tracePath = next;
      mode = "trace";
      i += 1;
      continue;
    }
    if (arg === "--min-semantic-share") {
      const next = argv[i + 1];
      if (next === undefined) {
        throw new Error("--min-semantic-share requires a numeric value in [0, 1].");
      }
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        throw new Error(
          `--min-semantic-share must be a finite number in [0, 1] (received "${next}").`,
        );
      }
      minSemanticShare = parsed;
      i += 1;
      continue;
    }
    if (arg === "--format") {
      const next = argv[i + 1];
      if (next !== "json" && next !== "text") {
        throw new Error(`--format must be "json" or "text" (received "${String(next)}").`);
      }
      format = next;
      i += 1;
      continue;
    }
    if (!arg.startsWith("-") && tracePath === undefined) {
      tracePath = arg;
      mode = "trace";
      continue;
    }
    throw new Error(`Unknown CLI argument: "${arg}".`);
  }

  if (mode === undefined) {
    throw new Error("Specify either --trace <path.jsonl> or --demo (use --help for usage).");
  }
  if (mode === "trace" && tracePath === undefined) {
    throw new Error("--trace requires a file path argument.");
  }

  return {
    mode,
    tracePath,
    minSemanticShare,
    format,
  };
}

function formatTextReport(report: GroundingCliReport): string {
  const lines: string[] = [];
  lines.push(`Grounding Report (${report.mode}) — status: ${report.status.toUpperCase()}`);
  if (report.tracePath !== undefined) {
    lines.push(`Trace: ${report.tracePath}`);
  }
  if (report.parseErrors !== undefined && report.parseErrors.length > 0) {
    lines.push(`Parse errors (${report.parseErrors.length}):`);
    for (const err of report.parseErrors) {
      lines.push(`  Line ${err.line} [${err.kind}]: ${err.message}`);
    }
    return lines.join("\n");
  }

  const summary = report.summary;
  if (summary === undefined) {
    return lines.join("\n");
  }

  const shareText =
    summary.semanticShare === null ? "n/a" : `${(summary.semanticShare * 100).toFixed(1)}%`;
  lines.push(
    `Actions: ${summary.totalActions} (semantic: ${summary.semanticActionCount}, visual fallback: ${summary.visualFallbackCount}, semanticShare: ${shareText})`,
  );
  if (summary.minSemanticShare !== undefined) {
    lines.push(
      `Threshold: ${(summary.minSemanticShare * 100).toFixed(1)}% (belowThreshold: ${String(summary.semanticShareBelowThreshold)})`,
    );
  }
  lines.push(
    `By source: uia=${summary.countsBySource.uia} uia_raw=${summary.countsBySource.uia_raw} ocr=${summary.countsBySource.ocr} screenshot_point=${summary.countsBySource.screenshot_point}`,
  );
  if (summary.fallbackCounts.length > 0) {
    lines.push("Fallback transitions:");
    for (const fb of summary.fallbackCounts) {
      lines.push(`  ${fb.fallback_from} -> ${fb.source} (${fb.fallback_reason}): ${fb.count}`);
    }
  }
  return lines.join("\n");
}

/** Runs a read-only 4-rung fixture demonstration covering uia, uia_raw, ocr, and screenshot_point + point probe. */
export async function runReadOnlyGroundingDemo(): Promise<{
  readonly entries: readonly GroundingTraceEntry[];
  readonly pointProbe?: ProbePointResult | undefined;
}> {
  const toolbarLines: readonly OcrLineBox[] = [
    {
      text: "Export Sheet PDF",
      box: { x: 420, y: 74, width: 132, height: 22 },
      words: [
        { text: "Export", box: { x: 420, y: 74, width: 46, height: 22 } },
        { text: "Sheet", box: { x: 470, y: 74, width: 40, height: 22 } },
        { text: "PDF", box: { x: 514, y: 74, width: 38, height: 22 } },
      ],
    },
  ];

  const probeCropLines: readonly OcrLineBox[] = [
    {
      text: "Canvas Viewport",
      box: { x: 580, y: 398, width: 120, height: 20 },
      words: [
        { text: "Canvas", box: { x: 580, y: 398, width: 56, height: 20 } },
        { text: "Viewport", box: { x: 640, y: 398, width: 60, height: 20 } },
      ],
    },
  ];

  const ocrEngine = createFixtureLocalOcrAdapter({
    engineId: "fixture_local",
    availableLanguages: ["en-US"],
    resolveLines: (req) =>
      req.cropLabel?.startsWith("point-probe-") ? probeCropLines : toolbarLines,
  });

  const windowBounds = { x: 0, y: 0, width: 1440, height: 900 };
  const fixtureImage = path.join("fixtures", "desktop-window.png");

  // Step 0: Rung 1 (`uia`) — standard control-view button
  const uiaControlTree: UiaNode = {
    id: "win-1",
    controlType: "Window",
    name: "Design Host",
    children: [
      {
        id: "btn-save",
        controlType: "Button",
        name: "Save Model",
        automationId: "SaveButton",
        patterns: ["InvokePattern"],
        boundingRect: { x: 40, y: 20, width: 110, height: 32 },
      },
    ],
  };
  const step0 = await resolveDesktopTarget(
    { step: 0, action: "click_save", label: "Save Model" },
    { controlViewRoot: uiaControlTree, rawViewRoot: uiaControlTree, ocrEngine },
  );

  // Step 1: Rung 2 (`uia_raw`) — browser-engine host exposing only panes in control view
  const paneOnlyControlTree: UiaNode = {
    id: "host-win",
    controlType: "Window",
    name: "WebView Host",
    children: [{ id: "pane-1", controlType: "Pane", name: "Chrome Legacy Window" }],
  };
  const rawViewTree: UiaNode = {
    id: "host-win",
    controlType: "Window",
    name: "WebView Host",
    children: [
      {
        id: "pane-1",
        controlType: "Pane",
        children: [
          {
            id: "raw-tab-sheets",
            controlType: "TabItem",
            name: "Sheets",
            patterns: ["SelectionItemPattern"],
            boundingRect: { x: 180, y: 60, width: 84, height: 28 },
          },
        ],
      },
    ],
  };
  const step1 = await resolveDesktopTarget(
    { step: 1, action: "select_sheets_tab", label: "Sheets" },
    { controlViewRoot: paneOnlyControlTree, rawViewRoot: rawViewTree, ocrEngine },
  );

  // Step 2: Rung 3 (`ocr`) — owner-drawn toolbar absent from both control and raw views
  const step2 = await resolveDesktopTarget(
    {
      step: 2,
      action: "click_export_pdf",
      label: "Export Sheet PDF",
      windowCrop: {
        imagePath: fixtureImage,
        crop: { x: 380, y: 50, width: 240, height: 64 },
        windowBounds,
        languageTag: "en-US",
        cropLabel: "toolbar-export",
      },
    },
    { controlViewRoot: paneOnlyControlTree, rawViewRoot: paneOnlyControlTree, ocrEngine },
  );

  // Step 3: Rung 4 (`screenshot_point`) — custom icon without text match, probed before click
  const step3 = await resolveDesktopTarget(
    {
      step: 3,
      action: "click_canvas_marker",
      label: "Hidden Icon",
      windowCrop: {
        imagePath: fixtureImage,
        crop: { x: 380, y: 50, width: 240, height: 64 },
        windowBounds,
        languageTag: "en-US",
        cropLabel: "toolbar-export",
      },
      screenshotFallbackPoint: { x: 640, y: 408 },
    },
    {
      controlViewRoot: paneOnlyControlTree,
      rawViewRoot: paneOnlyControlTree,
      ocrEngine,
      elementFromPoint: () => ({
        controlType: "Pane",
        automationId: "CanvasViewport",
        isActionable: false,
      }),
    },
  );

  const entries: GroundingTraceEntry[] = [];
  for (const res of [step0, step1, step2, step3]) {
    if (res.resolved) {
      entries.push(res.traceEntry);
    }
  }

  return {
    entries,
    pointProbe: step3.resolved ? step3.pointProbe : undefined,
  };
}

/** Programmatic entrypoint for the desktop grounding MutinyBench CLI. Returns exit code (`0` or `1`). */
export async function runDesktopGroundingCli(
  argv: readonly string[],
  io?: CliIo,
): Promise<number> {
  const stdout = io?.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
  const stderr = io?.stderr ?? ((text: string) => process.stderr.write(`${text}\n`));
  const readFile = io?.readFile ?? ((filePath: string) => readFileSync(filePath, "utf8"));

  let parsedArgs: ParsedCliArgs;
  try {
    parsedArgs = parseCliArgs(argv);
  } catch (error) {
    stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (parsedArgs.mode === "help") {
    stdout(USAGE_TEXT);
    return 0;
  }

  let entries: readonly GroundingTraceEntry[];
  let demoPointProbe: ProbePointResult | undefined;

  if (parsedArgs.mode === "trace") {
    const tracePath = parsedArgs.tracePath ?? "";
    let rawText: string;
    try {
      rawText = readFile(tracePath);
    } catch (error) {
      stderr(
        `Failed to read grounding trace "${tracePath}": ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }

    const parsedTrace = parseGroundingTraceJsonl(rawText);
    if (!parsedTrace.ok) {
      const errorReport: GroundingCliReport = {
        ok: false,
        mode: "trace",
        status: "invalid_trace",
        tracePath,
        parseErrors: parsedTrace.errors,
      };
      stdout(
        parsedArgs.format === "json"
          ? JSON.stringify(errorReport, null, 2)
          : formatTextReport(errorReport),
      );
      return 1;
    }
    entries = parsedTrace.entries;
  } else {
    const demo = await runReadOnlyGroundingDemo();
    entries = demo.entries;
    demoPointProbe = demo.pointProbe;
  }

  const summary = summarizeGroundingSources(
    entries,
    parsedArgs.minSemanticShare !== undefined
      ? { minSemanticShare: parsedArgs.minSemanticShare }
      : undefined,
  );

  let status: GroundingCliReport["status"] = "pass";
  let ok = true;
  if (summary.semanticShareBelowThreshold === true) {
    status = "regression";
    ok = false;
  } else if (
    parsedArgs.minSemanticShare !== undefined &&
    summary.semanticShareBelowThreshold === null
  ) {
    status = "indeterminate";
    ok = false;
  }

  const report: GroundingCliReport = {
    ok,
    mode: parsedArgs.mode,
    status,
    ...(parsedArgs.tracePath !== undefined ? { tracePath: parsedArgs.tracePath } : {}),
    summary,
    ...(parsedArgs.mode === "demo" ? { demoEntries: entries } : {}),
    ...(demoPointProbe !== undefined ? { demoPointProbe } : {}),
  };

  stdout(
    parsedArgs.format === "json" ? JSON.stringify(report, null, 2) : formatTextReport(report),
  );
  return ok ? 0 : 1;
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runDesktopGroundingCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
