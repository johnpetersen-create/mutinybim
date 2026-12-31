// SPDX-License-Identifier: Apache-2.0
/**
 * Targeted local-only OCR adapter and strict boundary schemas for desktop
 * computer-use grounding (#3528).
 *
 * Guarantees:
 * - Zero network egress: only local file paths and local OS/fixture engines are accepted.
 * - Zero shell interpolation: dynamic arguments (image path, crop bounds, language tag)
 *   are passed exclusively through structured environment variables to `execFile`.
 * - Missing OCR language packs degrade explicitly with `fallbackReason: "ocr_pack_unavailable"`
 *   instead of throwing unhandled exceptions.
 * - Every OCR text payload is wrapped via `wrapUntrustedOcrText` (`trusted: false`,
 *   `isProofOfAction: false`, `localOnly: true`).
 */

import { execFile } from "node:child_process";
import { z } from "zod";
import {
  fallbackReasonSchema,
  untrustedOcrObservationSchema,
  wrapUntrustedOcrText,
  type FallbackReason,
  type UntrustedOcrObservation,
} from "./grounding-source";

export const LOCAL_OCR_ENGINES = [
  "windows_media_ocr",
  "macos_vision",
  "fixture_local",
] as const;

export type LocalOcrEngineId = (typeof LOCAL_OCR_ENGINES)[number];

export const DEFAULT_OCR_LANGUAGE_TAG = "en-US";
export const DEFAULT_MAX_OCR_CROP_PIXELS = 4_000_000;
export const DEFAULT_OCR_TIMEOUT_MS = 5_000;
export const MAX_OCR_TIMEOUT_MS = 30_000;

const BCP47_LANGUAGE_TAG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const REMOTE_OR_URI_SCHEME_RE = /^(?:https?|ftp|file|data|ws|wss):/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const screenRectSchema: z.ZodType<ScreenRect> = z.looseObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export const screenPointSchema: z.ZodType<ScreenPoint> = z.looseObject({
  x: z.number().finite(),
  y: z.number().finite(),
});

/** Validates that an image path is strictly local and free of control characters. */
export function assertLocalImagePath(imagePath: string): string {
  const trimmed = imagePath.trim();
  if (trimmed.length === 0) {
    throw new Error("OCR imagePath must be a non-empty local file path.");
  }
  if (CONTROL_CHAR_RE.test(imagePath)) {
    throw new Error("OCR imagePath must not contain control characters or newlines.");
  }
  if (REMOTE_OR_URI_SCHEME_RE.test(trimmed)) {
    throw new Error(`OCR imagePath must be a local file path (refused URI scheme in "${trimmed}").`);
  }
  return trimmed;
}

/** Validates a BCP-47 language tag (e.g. `en-US`, `de-DE`, `fr`). */
export function assertValidLanguageTag(languageTag: string): string {
  const trimmed = languageTag.trim();
  if (!BCP47_LANGUAGE_TAG_RE.test(trimmed)) {
    throw new Error(`Invalid BCP-47 OCR language tag: "${languageTag}".`);
  }
  return trimmed;
}

export interface OcrCropRequest {
  readonly imagePath: string;
  readonly crop: ScreenRect;
  readonly windowBounds?: ScreenRect | undefined;
  readonly languageTag?: string | undefined;
  readonly cropLabel?: string | undefined;
  readonly maxCropPixels?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export const ocrCropRequestSchema: z.ZodType<OcrCropRequest> = z
  .looseObject({
    imagePath: z.string().min(1),
    crop: screenRectSchema,
    windowBounds: screenRectSchema.optional(),
    languageTag: z.string().min(1).optional(),
    cropLabel: z.string().min(1).optional(),
    maxCropPixels: z.number().int().positive().max(16_000_000).optional(),
    timeoutMs: z.number().finite().positive().max(MAX_OCR_TIMEOUT_MS).optional(),
  })
  .superRefine((req, ctx) => {
    try {
      assertLocalImagePath(req.imagePath);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        path: ["imagePath"],
        message: error instanceof Error ? error.message : String(error),
      });
    }
    if (req.languageTag !== undefined) {
      try {
        assertValidLanguageTag(req.languageTag);
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          path: ["languageTag"],
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });

/**
 * Clamps a requested crop rectangle to stay inside `bounds`.
 * Returns `null` when the crop does not overlap `bounds` with positive area.
 */
export function clampCropToBounds(crop: ScreenRect, bounds: ScreenRect): ScreenRect | null {
  const left = Math.max(crop.x, bounds.x);
  const top = Math.max(crop.y, bounds.y);
  const right = Math.min(crop.x + crop.width, bounds.x + bounds.width);
  const bottom = Math.min(crop.y + crop.height, bounds.y + bounds.height);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) {
    return null;
  }
  return { x: left, y: top, width, height };
}

/** Returns the geometric center point of a screen rectangle. */
export function rectCenter(rect: ScreenRect): ScreenPoint {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

export interface OcrWordBox {
  readonly text: string;
  readonly box: ScreenRect;
  readonly confidence?: number | undefined;
}

export const ocrWordBoxSchema: z.ZodType<OcrWordBox> = z.looseObject({
  text: z.string(),
  box: screenRectSchema,
  confidence: z.number().finite().min(0).max(1).optional(),
});

export interface OcrLineBox {
  readonly text: string;
  readonly box: ScreenRect;
  readonly words: readonly OcrWordBox[];
}

export const ocrLineBoxSchema: z.ZodType<OcrLineBox> = z.looseObject({
  text: z.string(),
  box: screenRectSchema,
  words: z.array(ocrWordBoxSchema),
});

export interface OcrLanguageAvailability {
  readonly available: boolean;
  readonly requestedLanguageTag: string;
  readonly resolvedLanguageTag?: string | undefined;
  readonly availableLanguages: readonly string[];
  readonly reason?: "ocr_pack_unavailable" | undefined;
}

export const ocrLanguageAvailabilitySchema: z.ZodType<OcrLanguageAvailability> = z.looseObject({
  available: z.boolean(),
  requestedLanguageTag: z.string().min(1),
  resolvedLanguageTag: z.string().min(1).optional(),
  availableLanguages: z.array(z.string()),
  reason: z.literal("ocr_pack_unavailable").optional(),
});

export interface LocalOcrSuccessResult {
  readonly ok: true;
  readonly engine: LocalOcrEngineId;
  readonly localOnly: true;
  readonly languageTag: string;
  readonly crop: ScreenRect;
  readonly lines: readonly OcrLineBox[];
  readonly observation: UntrustedOcrObservation;
  readonly durationMs: number;
}

export interface LocalOcrFailureResult {
  readonly ok: false;
  readonly engine: LocalOcrEngineId;
  readonly localOnly: true;
  readonly requestedLanguageTag: string;
  readonly fallbackReason: FallbackReason;
  readonly message: string;
  readonly availableLanguages?: readonly string[] | undefined;
  readonly durationMs: number;
}

export type LocalOcrResult = LocalOcrSuccessResult | LocalOcrFailureResult;

export const localOcrEngineIdSchema: z.ZodType<LocalOcrEngineId> = z.enum(LOCAL_OCR_ENGINES);

export const localOcrSuccessResultSchema: z.ZodType<LocalOcrSuccessResult> = z.looseObject({
  ok: z.literal(true),
  engine: localOcrEngineIdSchema,
  localOnly: z.literal(true),
  languageTag: z.string().min(1),
  crop: screenRectSchema,
  lines: z.array(ocrLineBoxSchema),
  observation: untrustedOcrObservationSchema,
  durationMs: z.number().finite().nonnegative(),
});

export const localOcrFailureResultSchema: z.ZodType<LocalOcrFailureResult> = z.looseObject({
  ok: z.literal(false),
  engine: localOcrEngineIdSchema,
  localOnly: z.literal(true),
  requestedLanguageTag: z.string().min(1),
  fallbackReason: fallbackReasonSchema,
  message: z.string().min(1),
  availableLanguages: z.array(z.string()).optional(),
  durationMs: z.number().finite().nonnegative(),
});

export const localOcrResultSchema: z.ZodType<LocalOcrResult> = z.union([
  localOcrSuccessResultSchema,
  localOcrFailureResultSchema,
]);

export interface LocalOcrEngine {
  readonly engineId: LocalOcrEngineId;
  readonly localOnly: true;
  checkLanguageAvailability(languageTag: string): Promise<OcrLanguageAvailability>;
  recognizeCrop(request: OcrCropRequest): Promise<LocalOcrResult>;
}

export interface OcrTargetMatch {
  readonly matchedText: string;
  readonly screenBox: ScreenRect;
  readonly center: ScreenPoint;
  readonly matchKind: "exact_line" | "exact_word" | "contains_line";
  readonly observation: UntrustedOcrObservation;
}

export interface FindOcrLabelOptions {
  readonly caseSensitive?: boolean | undefined;
}

function normalizeForMatch(value: string, caseSensitive: boolean): string {
  const collapsed = value.trim().replace(/\s+/g, " ");
  return caseSensitive ? collapsed : collapsed.toLowerCase();
}

function unionRects(rects: readonly ScreenRect[]): ScreenRect {
  const first = rects[0];
  if (first === undefined) {
    throw new Error("Cannot compute union of empty rect list.");
  }
  let left = first.x;
  let top = first.y;
  let right = first.x + first.width;
  let bottom = first.y + first.height;
  for (let i = 1; i < rects.length; i += 1) {
    const r = rects[i];
    if (r === undefined) continue;
    left = Math.min(left, r.x);
    top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.width);
    bottom = Math.max(bottom, r.y + r.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Searches a successful local OCR result for a target label and returns
 * screen-coordinate bounding boxes in priority order:
 * 1. Exact line text matches
 * 2. Exact contiguous word / word-sequence matches
 * 3. Substring line matches
 */
export function findOcrLabelMatches(
  result: LocalOcrSuccessResult,
  query: string,
  options?: FindOcrLabelOptions,
): readonly OcrTargetMatch[] {
  const caseSensitive = options?.caseSensitive ?? false;
  const target = normalizeForMatch(query, caseSensitive);
  if (target.length === 0) {
    return [];
  }

  const exactLines: OcrTargetMatch[] = [];
  const exactWords: OcrTargetMatch[] = [];
  const containsLines: OcrTargetMatch[] = [];
  const targetTokens = target.split(" ");

  for (const line of result.lines) {
    const normLine = normalizeForMatch(line.text, caseSensitive);
    if (normLine === target) {
      exactLines.push({
        matchedText: line.text,
        screenBox: line.box,
        center: rectCenter(line.box),
        matchKind: "exact_line",
        observation: result.observation,
      });
      continue;
    }

    // Check contiguous word-sequence exact matches for tighter click boxes.
    let matchedInWords = false;
    if (line.words.length >= targetTokens.length) {
      for (let start = 0; start <= line.words.length - targetTokens.length; start += 1) {
        let allMatch = true;
        const matchedSlice: OcrWordBox[] = [];
        for (let offset = 0; offset < targetTokens.length; offset += 1) {
          const word = line.words[start + offset];
          const expectedToken = targetTokens[offset];
          if (word === undefined || expectedToken === undefined) {
            allMatch = false;
            break;
          }
          if (normalizeForMatch(word.text, caseSensitive) !== expectedToken) {
            allMatch = false;
            break;
          }
          matchedSlice.push(word);
        }
        if (allMatch && matchedSlice.length > 0) {
          const combinedBox = unionRects(matchedSlice.map((w) => w.box));
          exactWords.push({
            matchedText: matchedSlice.map((w) => w.text).join(" "),
            screenBox: combinedBox,
            center: rectCenter(combinedBox),
            matchKind: "exact_word",
            observation: result.observation,
          });
          matchedInWords = true;
        }
      }
    }

    if (!matchedInWords && normLine.includes(target)) {
      containsLines.push({
        matchedText: line.text,
        screenBox: line.box,
        center: rectCenter(line.box),
        matchKind: "contains_line",
        observation: result.observation,
      });
    }
  }

  if (exactLines.length > 0) return exactLines;
  if (exactWords.length > 0) return exactWords;
  return containsLines;
}

/**
 * Static, read-only PowerShell WinRT script invoking `Windows.Media.Ocr.OcrEngine`
 * purely locally. Reads all dynamic inputs from `MUTINY_OCR_*` environment variables
 * so no external input is ever interpolated into PowerShell syntax.
 */
const WINDOWS_MEDIA_OCR_PS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
  "[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]",
  "[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]",
  "[void][Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType=WindowsRuntime]",
  "[void][Windows.Graphics.Imaging.BitmapBounds, Windows.Graphics.Imaging, ContentType=WindowsRuntime]",
  "[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]",
  "[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]",
  "[void][Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]",
  "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
  "function Await-WinRt([object]$op, [Type]$resultType) { $m = $asTaskGeneric.MakeGenericMethod($resultType); $t = $m.Invoke($null, @($op)); $t.Wait(); return $t.Result }",
  "$reqLang = $env:MUTINY_OCR_LANG",
  "$available = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })",
  "$lang = [Windows.Globalization.Language]::new($reqLang)",
  "if (-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {",
  "  @{ ok = $false; status = 'language_unavailable'; requestedLanguageTag = $reqLang; availableLanguages = $available } | ConvertTo-Json -Depth 4 -Compress",
  "  exit 0",
  "}",
  "if ($env:MUTINY_OCR_MODE -eq 'check_language') {",
  "  @{ ok = $true; status = 'language_available'; languageTag = $lang.LanguageTag; availableLanguages = $available } | ConvertTo-Json -Depth 4 -Compress",
  "  exit 0",
  "}",
  "$imgPath = [System.IO.Path]::GetFullPath($env:MUTINY_OCR_IMAGE_PATH)",
  "$cropX = [int]$env:MUTINY_OCR_CROP_X; $cropY = [int]$env:MUTINY_OCR_CROP_Y",
  "$cropW = [int]$env:MUTINY_OCR_CROP_W; $cropH = [int]$env:MUTINY_OCR_CROP_H",
  "$offsetX = [double]$env:MUTINY_OCR_SCREEN_OFFSET_X; $offsetY = [double]$env:MUTINY_OCR_SCREEN_OFFSET_Y",
  "$file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])",
  "$stream = Await-WinRt ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])",
  "$decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])",
  "$bounds = New-Object Windows.Graphics.Imaging.BitmapBounds",
  "$bounds.X = [uint32][Math]::Max(0, $cropX); $bounds.Y = [uint32][Math]::Max(0, $cropY)",
  "$bounds.Width = [uint32][Math]::Min($cropW, [int]$decoder.PixelWidth - [int]$bounds.X)",
  "$bounds.Height = [uint32][Math]::Min($cropH, [int]$decoder.PixelHeight - [int]$bounds.Y)",
  "$transform = New-Object Windows.Graphics.Imaging.BitmapTransform",
  "$transform.Bounds = $bounds",
  "$bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync($decoder.BitmapPixelFormat, $decoder.BitmapAlphaMode, $transform, [Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])",
  "$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)",
  "if ($null -eq $engine) { @{ ok = $false; status = 'language_unavailable'; requestedLanguageTag = $reqLang; availableLanguages = $available } | ConvertTo-Json -Depth 4 -Compress; exit 0 }",
  "$ocr = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])",
  "$linesOut = @()",
  "foreach ($line in $ocr.Lines) {",
  "  $wordsOut = @(); $minX = [double]::PositiveInfinity; $minY = [double]::PositiveInfinity; $maxX = [double]::NegativeInfinity; $maxY = [double]::NegativeInfinity",
  "  foreach ($w in $line.Words) {",
  "    $r = $w.BoundingRect",
  "    $wx = $offsetX + $r.X; $wy = $offsetY + $r.Y; $ww = $r.Width; $wh = $r.Height",
  "    if ($wx -lt $minX) { $minX = $wx }; if ($wy -lt $minY) { $minY = $wy }",
  "    if (($wx + $ww) -gt $maxX) { $maxX = $wx + $ww }; if (($wy + $wh) -gt $maxY) { $maxY = $wy + $wh }",
  "    $wordsOut += @{ text = $w.Text; box = @{ x = $wx; y = $wy; width = $ww; height = $wh } }",
  "  }",
  "  if ($wordsOut.Count -gt 0) {",
  "    $linesOut += @{ text = $line.Text; box = @{ x = $minX; y = $minY; width = [Math]::Max(1, $maxX - $minX); height = [Math]::Max(1, $maxY - $minY) }; words = $wordsOut }",
  "  }",
  "}",
  "@{ ok = $true; status = 'ok'; languageTag = $lang.LanguageTag; availableLanguages = $available; lines = $linesOut } | ConvertTo-Json -Depth 8 -Compress",
].join("\n");

export interface WindowsMediaOcrCommandSpec {
  readonly executable: "powershell.exe" | "pwsh";
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly effectiveCrop: ScreenRect;
  readonly languageTag: string;
  readonly timeoutMs: number;
  readonly localOnly: true;
  readonly readOnly: true;
}

export interface BuildWindowsOcrCommandOptions {
  readonly executable?: "powershell.exe" | "pwsh" | undefined;
}

/**
 * Validates and clamps an OCR crop request and builds an injection-safe
 * `Windows.Media.Ocr` WinRT PowerShell command specification.
 */
export function buildWindowsMediaOcrCommand(
  request: OcrCropRequest,
  options?: BuildWindowsOcrCommandOptions,
): WindowsMediaOcrCommandSpec {
  const parsed = ocrCropRequestSchema.safeParse(request);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid Windows.Media.Ocr request: ${detail}`);
  }

  const data = parsed.data;
  const imagePath = assertLocalImagePath(data.imagePath);
  const languageTag = assertValidLanguageTag(data.languageTag ?? DEFAULT_OCR_LANGUAGE_TAG);
  const effectiveCrop =
    data.windowBounds !== undefined
      ? clampCropToBounds(data.crop, data.windowBounds)
      : data.crop;

  if (effectiveCrop === null) {
    throw new Error("OCR crop does not overlap windowBounds (empty intersection).");
  }

  const cropX = Math.floor(effectiveCrop.x);
  const cropY = Math.floor(effectiveCrop.y);
  const cropW = Math.ceil(effectiveCrop.width);
  const cropH = Math.ceil(effectiveCrop.height);
  const maxPixels = data.maxCropPixels ?? DEFAULT_MAX_OCR_CROP_PIXELS;
  if (cropW * cropH > maxPixels) {
    throw new Error(
      `OCR crop area (${cropW}x${cropH} = ${cropW * cropH} px) exceeds maxCropPixels (${maxPixels}).`,
    );
  }

  const relativeX = data.windowBounds !== undefined ? Math.max(0, Math.floor(effectiveCrop.x - data.windowBounds.x)) : Math.max(0, cropX);
  const relativeY = data.windowBounds !== undefined ? Math.max(0, Math.floor(effectiveCrop.y - data.windowBounds.y)) : Math.max(0, cropY);

  return {
    executable: options?.executable ?? "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      WINDOWS_MEDIA_OCR_PS_SCRIPT,
    ],
    env: {
      MUTINY_OCR_MODE: "recognize",
      MUTINY_OCR_IMAGE_PATH: imagePath,
      MUTINY_OCR_CROP_X: String(relativeX),
      MUTINY_OCR_CROP_Y: String(relativeY),
      MUTINY_OCR_CROP_W: String(cropW),
      MUTINY_OCR_CROP_H: String(cropH),
      MUTINY_OCR_SCREEN_OFFSET_X: String(effectiveCrop.x),
      MUTINY_OCR_SCREEN_OFFSET_Y: String(effectiveCrop.y),
      MUTINY_OCR_LANG: languageTag,
    },
    effectiveCrop,
    languageTag,
    timeoutMs: data.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS,
    localOnly: true,
    readOnly: true,
  };
}

/** Builds a read-only `Windows.Media.Ocr` language availability check command. */
export function buildWindowsLanguageCheckCommand(
  languageTag: string,
  options?: BuildWindowsOcrCommandOptions,
): Omit<WindowsMediaOcrCommandSpec, "effectiveCrop"> {
  const validTag = assertValidLanguageTag(languageTag);
  return {
    executable: options?.executable ?? "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      WINDOWS_MEDIA_OCR_PS_SCRIPT,
    ],
    env: {
      MUTINY_OCR_MODE: "check_language",
      MUTINY_OCR_LANG: validTag,
    },
    languageTag: validTag,
    timeoutMs: DEFAULT_OCR_TIMEOUT_MS,
    localOnly: true,
    readOnly: true,
  };
}

interface WindowsOcrRawPayload {
  readonly ok: boolean;
  readonly status?: string | undefined;
  readonly languageTag?: string | undefined;
  readonly requestedLanguageTag?: string | undefined;
  readonly availableLanguages?: readonly string[] | undefined;
  readonly lines?: readonly OcrLineBox[] | undefined;
  readonly message?: string | undefined;
}

const windowsOcrRawPayloadSchema: z.ZodType<WindowsOcrRawPayload> = z.looseObject({
  ok: z.boolean(),
  status: z.string().optional(),
  languageTag: z.string().optional(),
  requestedLanguageTag: z.string().optional(),
  availableLanguages: z.array(z.string()).optional(),
  lines: z.array(ocrLineBoxSchema).optional(),
  message: z.string().optional(),
});

export interface ParseWindowsOcrOptions {
  readonly cropLabel?: string | undefined;
  readonly durationMs?: number | undefined;
}

/**
 * Strictly parses stdout from the `Windows.Media.Ocr` helper through Zod,
 * handling missing language packs cleanly and always wrapping recognized text
 * with `wrapUntrustedOcrText`.
 */
export function parseWindowsMediaOcrStdout(
  stdout: string,
  crop: ScreenRect,
  requestedLanguageTag: string,
  options?: ParseWindowsOcrOptions,
): LocalOcrResult {
  const durationMs = options?.durationMs ?? 0;
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      engine: "windows_media_ocr",
      localOnly: true,
      requestedLanguageTag,
      fallbackReason: "ocr_no_match",
      message: "Windows.Media.Ocr returned empty stdout.",
      durationMs,
    };
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(trimmed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      engine: "windows_media_ocr",
      localOnly: true,
      requestedLanguageTag,
      fallbackReason: "ocr_no_match",
      message: `Windows.Media.Ocr returned invalid JSON: ${detail}`,
      durationMs,
    };
  }

  const parsed = windowsOcrRawPayloadSchema.safeParse(rawJson);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    return {
      ok: false,
      engine: "windows_media_ocr",
      localOnly: true,
      requestedLanguageTag,
      fallbackReason: "ocr_no_match",
      message: `Windows.Media.Ocr payload failed schema validation: ${detail}`,
      durationMs,
    };
  }

  const payload = parsed.data;
  if (!payload.ok || payload.status === "language_unavailable") {
    const isLangUnavailable = payload.status === "language_unavailable";
    return {
      ok: false,
      engine: "windows_media_ocr",
      localOnly: true,
      requestedLanguageTag: payload.requestedLanguageTag ?? requestedLanguageTag,
      fallbackReason: isLangUnavailable ? "ocr_pack_unavailable" : "ocr_no_match",
      message:
        payload.message ??
        (isLangUnavailable
          ? `Windows.Media.Ocr language pack "${payload.requestedLanguageTag ?? requestedLanguageTag}" is not installed.`
          : "Windows.Media.Ocr did not recognize text."),
      ...(payload.availableLanguages !== undefined
        ? { availableLanguages: payload.availableLanguages }
        : {}),
      durationMs,
    };
  }

  const lines = payload.lines ?? [];
  const languageTag = payload.languageTag ?? requestedLanguageTag;
  const combinedText = lines.map((line) => line.text).join("\n");
  const observation = wrapUntrustedOcrText(combinedText, {
    languageTag,
    ...(options?.cropLabel !== undefined ? { cropLabel: options.cropLabel } : {}),
  });

  return {
    ok: true,
    engine: "windows_media_ocr",
    localOnly: true,
    languageTag,
    crop,
    lines,
    observation,
    durationMs,
  };
}

export interface LocalProcessRunInput {
  readonly executable: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

export interface LocalProcessRunOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export type LocalProcessRunner = (input: LocalProcessRunInput) => Promise<LocalProcessRunOutput>;

const defaultLocalProcessRunner: LocalProcessRunner = (input) =>
  new Promise<LocalProcessRunOutput>((resolve, reject) => {
    execFile(
      input.executable,
      [...input.args],
      {
        env: { ...process.env, ...input.env },
        timeout: input.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error !== null && typeof error.code !== "number") {
          reject(error);
          return;
        }
        const exitCode = error !== null && typeof error.code === "number" ? error.code : 0;
        resolve({ stdout, stderr, exitCode });
      },
    );
  });

export interface WindowsMediaOcrAdapterOptions {
  readonly runner?: LocalProcessRunner | undefined;
  readonly executable?: "powershell.exe" | "pwsh" | undefined;
  readonly now?: (() => number) | undefined;
}

/** Creates a local-only `Windows.Media.Ocr` engine adapter using `execFile` (never a shell). */
export function createWindowsMediaOcrAdapter(
  options?: WindowsMediaOcrAdapterOptions,
): LocalOcrEngine {
  const runner = options?.runner ?? defaultLocalProcessRunner;
  const now = options?.now ?? (() => Date.now());

  return {
    engineId: "windows_media_ocr",
    localOnly: true,

    async checkLanguageAvailability(languageTag: string): Promise<OcrLanguageAvailability> {
      const cmd = buildWindowsLanguageCheckCommand(languageTag, {
        executable: options?.executable,
      });
      try {
        const out = await runner({
          executable: cmd.executable,
          args: cmd.args,
          env: cmd.env,
          timeoutMs: cmd.timeoutMs,
        });
        const parsedJson: unknown = JSON.parse(out.stdout.trim());
        const parsed = windowsOcrRawPayloadSchema.safeParse(parsedJson);
        if (!parsed.success) {
          return {
            available: false,
            requestedLanguageTag: cmd.languageTag,
            availableLanguages: [],
            reason: "ocr_pack_unavailable",
          };
        }
        const payload = parsed.data;
        if (payload.ok && payload.status === "language_available") {
          return {
            available: true,
            requestedLanguageTag: cmd.languageTag,
            resolvedLanguageTag: payload.languageTag ?? cmd.languageTag,
            availableLanguages: payload.availableLanguages ?? [cmd.languageTag],
          };
        }
        return {
          available: false,
          requestedLanguageTag: cmd.languageTag,
          availableLanguages: payload.availableLanguages ?? [],
          reason: "ocr_pack_unavailable",
        };
      } catch {
        return {
          available: false,
          requestedLanguageTag: cmd.languageTag,
          availableLanguages: [],
          reason: "ocr_pack_unavailable",
        };
      }
    },

    async recognizeCrop(request: OcrCropRequest): Promise<LocalOcrResult> {
      const startedAt = now();
      const cmd = buildWindowsMediaOcrCommand(request, {
        executable: options?.executable,
      });
      try {
        const out = await runner({
          executable: cmd.executable,
          args: cmd.args,
          env: cmd.env,
          timeoutMs: cmd.timeoutMs,
        });
        const durationMs = Math.max(0, now() - startedAt);
        if (out.exitCode !== 0 && out.stdout.trim().length === 0) {
          return {
            ok: false,
            engine: "windows_media_ocr",
            localOnly: true,
            requestedLanguageTag: cmd.languageTag,
            fallbackReason: "ocr_pack_unavailable",
            message: `Windows.Media.Ocr exited with code ${out.exitCode}: ${out.stderr.trim() || "no output"}`,
            durationMs,
          };
        }
        return parseWindowsMediaOcrStdout(out.stdout, cmd.effectiveCrop, cmd.languageTag, {
          cropLabel: request.cropLabel,
          durationMs,
        });
      } catch (error) {
        const durationMs = Math.max(0, now() - startedAt);
        return {
          ok: false,
          engine: "windows_media_ocr",
          localOnly: true,
          requestedLanguageTag: cmd.languageTag,
          fallbackReason: "ocr_pack_unavailable",
          message: `Windows.Media.Ocr invocation failed: ${error instanceof Error ? error.message : String(error)}`,
          durationMs,
        };
      }
    },
  };
}

export interface FixtureOcrCropRecord {
  readonly cropLabel?: string | undefined;
  readonly imagePath?: string | undefined;
  readonly lines: readonly OcrLineBox[];
}

export interface FixtureLocalOcrAdapterOptions {
  readonly engineId?: "macos_vision" | "fixture_local" | undefined;
  readonly availableLanguages?: readonly string[] | undefined;
  readonly fixtures?: readonly FixtureOcrCropRecord[] | undefined;
  readonly resolveLines?: ((request: OcrCropRequest, effectiveCrop: ScreenRect) => readonly OcrLineBox[]) | undefined;
  readonly now?: (() => number) | undefined;
}

function matchesLanguageTag(requested: string, available: readonly string[]): string | undefined {
  const lower = requested.toLowerCase();
  const exact = available.find((tag) => tag.toLowerCase() === lower);
  if (exact !== undefined) return exact;
  const primary = lower.split("-")[0];
  if (primary === undefined) return undefined;
  return available.find((tag) => tag.toLowerCase().split("-")[0] === primary);
}

/**
 * Local-only fixture / macOS Vision testable OCR adapter.
 * Enforces the exact same local-path validation, crop clamping, language pack
 * checks, screen-coordinate line boxes, and `wrapUntrustedOcrText` guarantees
 * as the Windows WinRT adapter without calling any external API.
 */
export function createFixtureLocalOcrAdapter(
  options?: FixtureLocalOcrAdapterOptions,
): LocalOcrEngine {
  const engineId = options?.engineId ?? "fixture_local";
  const availableLanguages = options?.availableLanguages ?? [DEFAULT_OCR_LANGUAGE_TAG];
  const fixtures = options?.fixtures ?? [];
  const now = options?.now ?? (() => Date.now());

  return {
    engineId,
    localOnly: true,

    async checkLanguageAvailability(languageTag: string): Promise<OcrLanguageAvailability> {
      const validTag = assertValidLanguageTag(languageTag);
      const resolved = matchesLanguageTag(validTag, availableLanguages);
      if (resolved !== undefined) {
        return {
          available: true,
          requestedLanguageTag: validTag,
          resolvedLanguageTag: resolved,
          availableLanguages: [...availableLanguages],
        };
      }
      return {
        available: false,
        requestedLanguageTag: validTag,
        availableLanguages: [...availableLanguages],
        reason: "ocr_pack_unavailable",
      };
    },

    async recognizeCrop(request: OcrCropRequest): Promise<LocalOcrResult> {
      const startedAt = now();
      const parsed = ocrCropRequestSchema.safeParse(request);
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ");
        throw new Error(`Invalid local OCR crop request: ${detail}`);
      }

      const data = parsed.data;
      const requestedLanguageTag = assertValidLanguageTag(
        data.languageTag ?? DEFAULT_OCR_LANGUAGE_TAG,
      );
      const effectiveCrop =
        data.windowBounds !== undefined
          ? clampCropToBounds(data.crop, data.windowBounds)
          : data.crop;

      if (effectiveCrop === null) {
        return {
          ok: false,
          engine: engineId,
          localOnly: true,
          requestedLanguageTag,
          fallbackReason: "ocr_no_match",
          message: "Requested OCR crop does not overlap windowBounds.",
          durationMs: Math.max(0, now() - startedAt),
        };
      }

      const maxPixels = data.maxCropPixels ?? DEFAULT_MAX_OCR_CROP_PIXELS;
      if (Math.ceil(effectiveCrop.width) * Math.ceil(effectiveCrop.height) > maxPixels) {
        throw new Error(
          `OCR crop area exceeds maxCropPixels (${maxPixels}).`,
        );
      }

      const resolvedLanguage = matchesLanguageTag(requestedLanguageTag, availableLanguages);
      if (resolvedLanguage === undefined) {
        return {
          ok: false,
          engine: engineId,
          localOnly: true,
          requestedLanguageTag,
          fallbackReason: "ocr_pack_unavailable",
          message: `Local OCR language pack "${requestedLanguageTag}" is unavailable.`,
          availableLanguages: [...availableLanguages],
          durationMs: Math.max(0, now() - startedAt),
        };
      }

      let lines: readonly OcrLineBox[];
      if (options?.resolveLines !== undefined) {
        lines = options.resolveLines(data, effectiveCrop);
      } else {
        const matchedFixture = fixtures.find((entry) => {
          if (entry.cropLabel !== undefined && data.cropLabel !== undefined) {
            return entry.cropLabel === data.cropLabel;
          }
          if (entry.imagePath !== undefined) {
            return entry.imagePath === data.imagePath;
          }
          return entry.cropLabel === undefined && entry.imagePath === undefined;
        });
        lines = matchedFixture?.lines ?? [];
      }

      const combinedText = lines.map((line) => line.text).join("\n");
      const observation = wrapUntrustedOcrText(combinedText, {
        languageTag: resolvedLanguage,
        ...(data.cropLabel !== undefined ? { cropLabel: data.cropLabel } : {}),
      });

      return {
        ok: true,
        engine: engineId,
        localOnly: true,
        languageTag: resolvedLanguage,
        crop: effectiveCrop,
        lines,
        observation,
        durationMs: Math.max(0, now() - startedAt),
      };
    },
  };
}
