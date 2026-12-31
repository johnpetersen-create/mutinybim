import { lstat, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { UsageError } from "./options";

export type ConformanceBadgeStatus = "passing" | "failing" | "partial";

export interface ConformanceBadgeReport {
  readonly suite: string;
  readonly profile: string;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface ConformanceBadgeSummary {
  readonly suite: string;
  readonly profile: string;
  readonly status: ConformanceBadgeStatus;
  readonly label: string;
  readonly message: string;
  readonly ariaLabel: string;
  readonly width: number;
  readonly height: number;
}

const BADGE_HEIGHT = 22;
const HORIZONTAL_PADDING = 10;
const LABEL_FILL = "#334155";
const STATUS_FILLS = {
  passing: "#15803d",
  failing: "#b91c1c",
  partialSkipped: "#b45309",
  partialEmpty: "#475569",
} as const;

/** Strips ASCII control characters and collapses whitespace so badge text is always single-line and XML-safe. */
function sanitizeBadgeText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) out += " ";
    else out += value[i] ?? "";
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Strict XML 1.0 escaping for both element text and quoted attribute values. */
export function escapeBadgeXml(value: string): string {
  return sanitizeBadgeText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Deterministic pixel-width estimate for 11px Verdana/DejaVu Sans (no DOM or font engine required). */
function estimateTextWidthPx(text: string): number {
  let width = 0;
  for (const ch of text) {
    if ("ilI1!.,:;|' ".includes(ch)) width += 4.3;
    else if ("fjrt()-/".includes(ch)) width += 5.1;
    else if ("mwMW@#%&".includes(ch)) width += 9.8;
    else if (ch >= "A" && ch <= "Z") width += 7.9;
    else width += 6.7;
  }
  return Math.ceil(width);
}

function nonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

/** Computes the exact text, status, and geometry of a versioned conformance badge. */
export function describeConformanceBadge(report: ConformanceBadgeReport): ConformanceBadgeSummary & {
  readonly labelWidth: number;
  readonly messageWidth: number;
  readonly statusFill: string;
} {
  const suite = sanitizeBadgeText(report.suite) || "0.0.0";
  const profile = sanitizeBadgeText(report.profile) || "unknown";
  const passed = nonNegativeInt(report.passed);
  const failed = nonNegativeInt(report.failed);
  const skipped = nonNegativeInt(report.skipped);
  const executed = passed + failed;

  const label = `mutinybim conformance v${suite}`;
  let status: ConformanceBadgeStatus;
  let statusFill: string;
  let message: string;
  if (failed > 0) {
    status = "failing";
    statusFill = STATUS_FILLS.failing;
    message = `${profile}: ${passed}/${executed} failing`;
  } else if (passed > 0) {
    status = "passing";
    statusFill = STATUS_FILLS.passing;
    message = `${profile}: ${passed}/${executed} pass`;
  } else if (skipped > 0) {
    status = "partial";
    statusFill = STATUS_FILLS.partialSkipped;
    message = `${profile}: partial (${skipped} skipped)`;
  } else {
    status = "partial";
    statusFill = STATUS_FILLS.partialEmpty;
    message = `${profile}: 0 checks`;
  }

  const ariaLabel = `${label}: ${message}${status !== "partial" && skipped > 0 ? ` (${skipped} skipped)` : ""}`;
  const labelWidth = estimateTextWidthPx(label) + HORIZONTAL_PADDING * 2;
  const messageWidth = estimateTextWidthPx(message) + HORIZONTAL_PADDING * 2;
  return {
    suite,
    profile,
    status,
    statusFill,
    label,
    message,
    ariaLabel,
    labelWidth,
    messageWidth,
    width: labelWidth + messageWidth,
    height: BADGE_HEIGHT,
  };
}

/**
 * Renders a deterministic, zero-dependency, self-contained SVG badge tied explicitly
 * to `report.suite`. Readable on both light and dark backgrounds and safe against
 * SVG/XML injection from arbitrary string inputs.
 */
export function renderConformanceBadgeSvg(report: ConformanceBadgeReport): string {
  const info = describeConformanceBadge(report);
  const escapedAria = escapeBadgeXml(info.ariaLabel);
  const escapedLabel = escapeBadgeXml(info.label);
  const escapedMessage = escapeBadgeXml(info.message);
  const labelTextLen = (info.labelWidth - HORIZONTAL_PADDING * 2) * 10;
  const messageTextLen = (info.messageWidth - HORIZONTAL_PADDING * 2) * 10;
  const labelCenterX = Math.round((info.labelWidth / 2) * 10);
  const messageCenterX = Math.round((info.labelWidth + info.messageWidth / 2) * 10);
  const totalWidth = info.width;
  const height = info.height;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${height}" viewBox="0 0 ${totalWidth} ${height}" role="img" aria-label="${escapedAria}">`,
    `  <title>${escapedAria}</title>`,
    `  <defs>`,
    `    <linearGradient id="conformance-badge-sheen" x2="0" y2="100%">`,
    `      <stop offset="0" stop-color="#ffffff" stop-opacity=".1"/>`,
    `      <stop offset="1" stop-color="#000000" stop-opacity=".14"/>`,
    `    </linearGradient>`,
    `    <clipPath id="conformance-badge-clip">`,
    `      <rect width="${totalWidth}" height="${height}" rx="4" fill="#ffffff"/>`,
    `    </clipPath>`,
    `  </defs>`,
    `  <g clip-path="url(#conformance-badge-clip)">`,
    `    <rect width="${info.labelWidth}" height="${height}" fill="${LABEL_FILL}"/>`,
    `    <rect x="${info.labelWidth}" width="${info.messageWidth}" height="${height}" fill="${info.statusFill}"/>`,
    `    <rect width="${totalWidth}" height="${height}" fill="url(#conformance-badge-sheen)"/>`,
    `  </g>`,
    `  <rect x=".5" y=".5" width="${totalWidth - 1}" height="${height - 1}" rx="3.5" fill="none" stroke="#0f172a" stroke-opacity=".24"/>`,
    `  <rect x="1.5" y="1.5" width="${totalWidth - 3}" height="${height - 3}" rx="2.5" fill="none" stroke="#ffffff" stroke-opacity=".14"/>`,
    `  <g fill="#ffffff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">`,
    `    <text aria-hidden="true" x="${labelCenterX}" y="158" fill="#010101" fill-opacity=".32" transform="scale(.1)" textLength="${labelTextLen}">${escapedLabel}</text>`,
    `    <text x="${labelCenterX}" y="148" fill="#ffffff" transform="scale(.1)" textLength="${labelTextLen}">${escapedLabel}</text>`,
    `    <text aria-hidden="true" x="${messageCenterX}" y="158" fill="#010101" fill-opacity=".32" transform="scale(.1)" textLength="${messageTextLen}">${escapedMessage}</text>`,
    `    <text x="${messageCenterX}" y="148" fill="#ffffff" transform="scale(.1)" textLength="${messageTextLen}">${escapedMessage}</text>`,
    `  </g>`,
    `</svg>`,
    "",
  ].join("\n");
}

/** Fail-closed validation for `--badge <file.svg>` before running the conformance suite. */
export async function validateBadgeOutputPath(badgePath: string, target?: string): Promise<string> {
  const trimmed = badgePath.trim();
  if (!trimmed) throw new UsageError("--badge needs a .svg file path.");
  if (/[\\/]$/.test(trimmed)) throw new UsageError(`--badge path "${badgePath}" is a directory; give a .svg file path.`);
  const name = basename(trimmed);
  if (!name.toLowerCase().endsWith(".svg") || name.length <= 4) {
    throw new UsageError("--badge must write to a .svg file.");
  }
  const abs = resolve(trimmed);
  if (target !== undefined && !/^(?:ws|wss|http|https):\/\//i.test(target) && abs === resolve(target)) {
    throw new UsageError("--badge cannot overwrite --target.");
  }
  try {
    const linkInfo = await lstat(abs);
    if (linkInfo.isDirectory()) {
      throw new UsageError(`--badge path "${badgePath}" is a directory; give a .svg file path.`);
    }
    if (linkInfo.isSymbolicLink()) {
      try {
        const targetInfo = await stat(abs);
        if (targetInfo.isDirectory()) {
          throw new UsageError(`--badge path "${badgePath}" points to a directory; give a .svg file path.`);
        }
      } catch (err) {
        if (err instanceof UsageError) throw err;
      }
    }
  } catch (err) {
    if (err instanceof UsageError) throw err;
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT") {
      throw new UsageError(`--badge path "${badgePath}" cannot be used: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return trimmed;
}
