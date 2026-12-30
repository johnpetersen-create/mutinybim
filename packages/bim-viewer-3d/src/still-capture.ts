import * as THREE from "three";
import type {
  Point3MmTuple,
  StillRenderBackendId,
  StillRenderFormat,
  StillRenderSpec,
  ViewAtmosphere,
} from "@permitzip/bim-kernel";

/**
 * Deterministic high-resolution still image capture for `ModelViewer3D`.
 *
 * Supports PNG, JPEG, WebP (via canvas `toBlob` with `toDataURL` fallback) and
 * linear 16-bit floating-point HDR OpenEXR (via dynamically imported Three.js
 * `EXRExporter` reading from a `HalfFloatType` `WebGLRenderTarget`).
 *
 * Always restores original renderer size, pixel ratio, camera pose/projection,
 * atmosphere, and rendering backend in a `finally` block — including on
 * `AbortSignal` cancellation or encoding errors.
 */

const DEFAULT_WIDTH = 1920;
const DEFAULT_HEIGHT = 1080;
const DEFAULT_FORMAT: StillRenderFormat = "png";
const DEFAULT_SAMPLES = 32;
const DEFAULT_BACKEND_ID: StillRenderBackendId = "viewer.pathtracer";
const DEFAULT_QUALITY = 0.92;
const DEFAULT_MAX_TEXTURE_SIZE = 4096;

/** Camera pose tuple in model millimetres (Z-up) for still capture overrides. */
export interface StillCameraPose {
  readonly eyeMm: Point3MmTuple;
  readonly targetMm: Point3MmTuple;
  readonly fovDeg?: number;
}

/** Progress event emitted during multi-sample still capture and encoding. */
export interface StillCaptureProgress {
  readonly phase: "preparing" | "rendering" | "encoding" | "complete";
  readonly sample: number;
  readonly totalSamples: number;
  readonly fraction: number;
}

/** Encoded high-resolution still image artifact returned by `captureViewerStill`. */
export interface StillCaptureResult {
  readonly blob: Blob;
  readonly dataUrl?: string;
  readonly width: number;
  readonly height: number;
  readonly format: StillRenderFormat;
  readonly samples: number;
  readonly filename: string;
  readonly durationMs: number;
}

/**
 * Minimal structural host interface consumed by `captureViewerStill`.
 * Designed so both `ModelViewer3D` adapters and lightweight Node unit-test
 * harnesses can implement it without coupling to viewer internals.
 */
export interface StillCaptureHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  /** Read current viewport CSS size and device pixel ratio. */
  getSize(): { readonly width: number; readonly height: number; readonly pixelRatio: number };
  /** Resize the renderer/viewer to the requested dimensions and pixel ratio. */
  setSize(width: number, height: number, pixelRatio?: number): void;
  /** Render one frame (or one progressive accumulation sample). */
  renderSingleFrame(opts?: { readonly dirty?: boolean }): void | Promise<void>;
  /** Optional current backend id reader for restore after capture. */
  getBackendId?(): string | null;
  /** Optional rendering backend switcher (e.g. `"viewer.pathtracer"`). */
  applyBackend?(backendId: StillRenderBackendId | string | null): void | Promise<void>;
  /** Optional target sample configurator for progressive backends. */
  setBackendTargetSamples?(samples: number): void;
  /** Optional progressive accumulation reset hook. */
  resetAccumulation?(): void;
  /** Optional camera pose reader in model millimetres for state restore. */
  getCameraPose?(): StillCameraPose | null;
  /** Optional camera pose applicator in model millimetres. */
  applyCameraPose?(pose: StillCameraPose): void | Promise<void>;
  /** Optional atmosphere reader for state restore. */
  getAtmosphere?(): ViewAtmosphere | undefined;
  /** Optional atmosphere override applicator. */
  applyAtmosphere?(atmosphere: ViewAtmosphere | undefined): void | Promise<void>;
  /** Optional canvas accessor (defaults to `renderer.domElement`). */
  getCanvas?(): HTMLCanvasElement | null;
}

/**
 * Clamp requested still output dimensions to fit within the GPU's
 * `maxTextureSize` while preserving the requested aspect ratio.
 */
export function clampStillDimensions(
  width: number,
  height: number,
  maxTextureSize: number,
): { readonly width: number; readonly height: number } {
  const safeW = Math.max(1, Math.round(Number.isFinite(width) && width > 0 ? width : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(height) && height > 0 ? height : 1));
  const maxDim = Math.max(
    1,
    Math.floor(
      Number.isFinite(maxTextureSize) && maxTextureSize > 0
        ? maxTextureSize
        : DEFAULT_MAX_TEXTURE_SIZE,
    ),
  );

  if (safeW <= maxDim && safeH <= maxDim) {
    return { width: safeW, height: safeH };
  }

  const scale = maxDim / Math.max(safeW, safeH);
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function createAbortError(message = "Still capture aborted"): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

async function yieldBetweenSamples(): Promise<void> {
  if (typeof requestAnimationFrame === "function") {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
    return;
  }
  await Promise.resolve();
}

function mimeTypeForFormat(format: StillRenderFormat): string {
  switch (format) {
    case "png":
      return "image/png";
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "exr":
      return "image/x-exr";
  }
}

function fileExtensionForFormat(format: StillRenderFormat): string {
  return format === "jpeg" ? "jpg" : format;
}

function resolveFilename(
  requested: string | undefined,
  width: number,
  height: number,
  format: StillRenderFormat,
): string {
  const ext = fileExtensionForFormat(format);
  const trimmed = requested?.trim();
  if (!trimmed) {
    return `mutinybim-still-${width}x${height}.${ext}`;
  }
  // Strip any accidental directory components to keep filenames safe.
  const base = trimmed.replace(/^.*[\\/]/, "").trim();
  if (!base) {
    return `mutinybim-still-${width}x${height}.${ext}`;
  }
  const lower = base.toLowerCase();
  if (
    lower.endsWith(`.${ext}`) ||
    (format === "jpeg" && lower.endsWith(".jpeg"))
  ) {
    return base;
  }
  return `${base}.${ext}`;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === "function") {
    const binary = atob(base64);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(base64, "base64");
    const buffer = new ArrayBuffer(buf.byteLength);
    const bytes = new Uint8Array(buffer);
    bytes.set(buf);
    return bytes;
  }
  return new Uint8Array(new ArrayBuffer(0));
}

function dataUrlToBlob(dataUrl: string, fallbackMime: string): Blob {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) {
    return new Blob([dataUrl], { type: fallbackMime });
  }
  const header = dataUrl.slice(0, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /^data:([^;,]+)/i.exec(header);
  const mime = mimeMatch?.[1] || fallbackMime;
  if (header.includes(";base64")) {
    const bytes = decodeBase64ToBytes(payload);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(payload)], { type: mime });
}

interface CanvasLike {
  toBlob?: (
    callback: (blob: Blob | null) => void,
    type?: string,
    quality?: number,
  ) => void;
  toDataURL?: (type?: string, quality?: number) => string;
}

/** A live WebGL frame is readable only now. Take one snapshot and never go back for a data URL after encoding. */
export async function encodeRasterCanvas(
  canvas: CanvasLike | null | undefined,
  format: Exclude<StillRenderFormat, "exr">,
  options: { readonly quality?: number; readonly live?: boolean },
): Promise<{ readonly blob: Blob; readonly dataUrl?: string }> {
  if (!canvas) {
    throw new Error("Still capture failed: no rendering canvas is available.");
  }
  const mimeType = mimeTypeForFormat(format);
  const encoderQuality = format === "png" ? undefined : options.quality;

  const { toBlob } = canvas;
  if (typeof toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => {
      toBlob.call(canvas, (result) => resolve(result), mimeType, encoderQuality);
    });
    if (options.live) {
      if (!blob) throw new Error("Could not save the current frame. Try again.");
      return { blob };
    }
    if (blob) {
      const dataUrl =
        typeof canvas.toDataURL === "function"
          ? canvas.toDataURL(mimeType, encoderQuality)
          : undefined;
      return dataUrl !== undefined ? { blob, dataUrl } : { blob };
    }
  }

  if (typeof canvas.toDataURL === "function") {
    const dataUrl = canvas.toDataURL(mimeType, encoderQuality);
    const blob = dataUrlToBlob(dataUrl, mimeType);
    return options.live ? { blob } : { blob, dataUrl };
  }

  throw new Error(
    `Still capture failed: canvas supports neither toBlob nor toDataURL for ${format}.`,
  );
}

async function encodeHdrExr(
  host: StillCaptureHost,
  width: number,
  height: number,
): Promise<Blob> {
  const { EXRExporter } = await import("three/examples/jsm/exporters/EXRExporter.js");
  const hdrTarget = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });

  const prevTarget = host.renderer.getRenderTarget();
  try {
    host.renderer.setRenderTarget(hdrTarget);
    host.renderer.render(host.scene, host.camera);
    const exporter = new EXRExporter();
    const exrBytes = await exporter.parse(host.renderer, hdrTarget, {
      type: THREE.HalfFloatType,
    });
    return new Blob([exrBytes], { type: mimeTypeForFormat("exr") });
  } finally {
    host.renderer.setRenderTarget(prevTarget);
    hdrTarget.dispose();
  }
}

/**
 * Capture a high-resolution still image from a `StillCaptureHost`.
 *
 * Temporarily switches backend, resolution (clamped to `maxTextureSize`),
 * optional camera pose, and optional atmosphere, accumulates `samples` frames
 * while reporting progress and checking `opts.signal`, encodes PNG/JPEG/WebP
 * or 16-bit HDR EXR, and restores every mutated host property in `finally`.
 */
export async function captureViewerStill(
  host: StillCaptureHost,
  spec: Partial<StillRenderSpec>,
  opts?: {
    readonly onProgress?: (p: StillCaptureProgress) => void;
    readonly signal?: AbortSignal;
  },
): Promise<StillCaptureResult> {
  const startedAt = nowMs();
  const signal = opts?.signal;
  const onProgress = opts?.onProgress;

  const requestedWidth = spec.width ?? DEFAULT_WIDTH;
  const requestedHeight = spec.height ?? DEFAULT_HEIGHT;
  const format: StillRenderFormat = spec.format ?? DEFAULT_FORMAT;
  const { samples, quality: askedQuality } = spec;
  const totalSamples = Math.max(
    1,
    Math.min(
      256,
      Math.round(
        samples !== undefined && Number.isFinite(samples) && samples > 0
          ? samples
          : DEFAULT_SAMPLES,
      ),
    ),
  );
  const backendId: StillRenderBackendId = spec.backendId ?? DEFAULT_BACKEND_ID;
  const quality = Math.max(
    0.1,
    Math.min(1.0, askedQuality !== undefined && Number.isFinite(askedQuality) ? askedQuality : DEFAULT_QUALITY),
  );

  const maxTextureSize =
    host.renderer.capabilities &&
    Number.isFinite(host.renderer.capabilities.maxTextureSize) &&
    host.renderer.capabilities.maxTextureSize > 0
      ? host.renderer.capabilities.maxTextureSize
      : DEFAULT_MAX_TEXTURE_SIZE;

  const { width, height } = clampStillDimensions(requestedWidth, requestedHeight, maxTextureSize);
  const filename = resolveFilename(spec.filename, width, height, format);

  // Snapshot original host state before mutating anything so `finally` always restores cleanly.
  const origSize = host.getSize();
  const origBackendId = host.getBackendId ? host.getBackendId() : null;
  const origCameraPose = host.getCameraPose ? host.getCameraPose() : null;
  const origAtmosphere = host.getAtmosphere ? host.getAtmosphere() : undefined;
  const perspectiveCam =
    host.camera instanceof THREE.PerspectiveCamera ? host.camera : null;
  const origAspect = perspectiveCam ? perspectiveCam.aspect : null;
  const origFov = perspectiveCam ? perspectiveCam.fov : null;

  let sizeChanged = false;
  let backendChanged = false;
  let cameraPoseChanged = false;
  let cameraProjectionChanged = false;
  let atmosphereChanged = false;

  try {
    throwIfAborted(signal);
    onProgress?.({
      phase: "preparing",
      sample: 0,
      totalSamples,
      fraction: 0,
    });

    if (host.applyBackend) {
      await host.applyBackend(backendId);
      backendChanged = true;
    }
    throwIfAborted(signal);

    if (spec.atmosphere !== undefined && host.applyAtmosphere) {
      await host.applyAtmosphere(spec.atmosphere);
      atmosphereChanged = true;
    }
    throwIfAborted(signal);

    if (spec.eyeMm && spec.targetMm && host.applyCameraPose) {
      await host.applyCameraPose({
        eyeMm: spec.eyeMm,
        targetMm: spec.targetMm,
        ...(spec.fovDeg !== undefined ? { fovDeg: spec.fovDeg } : {}),
      });
      cameraPoseChanged = true;
    } else if (spec.fovDeg !== undefined && perspectiveCam) {
      perspectiveCam.fov = spec.fovDeg;
      cameraProjectionChanged = true;
    }
    throwIfAborted(signal);

    // Use pixelRatio = 1 so backing framebuffer matches requested pixel dimensions 1:1.
    host.setSize(width, height, 1);
    sizeChanged = true;

    if (perspectiveCam) {
      perspectiveCam.aspect = width / height;
      perspectiveCam.updateProjectionMatrix();
      cameraProjectionChanged = true;
    }

    host.setBackendTargetSamples?.(totalSamples);
    host.resetAccumulation?.();

    for (let sample = 1; sample <= totalSamples; sample += 1) {
      throwIfAborted(signal);
      await host.renderSingleFrame({ dirty: sample === 1 });
      onProgress?.({
        phase: "rendering",
        sample,
        totalSamples,
        fraction: sample / totalSamples,
      });
      if (sample < totalSamples) {
        await yieldBetweenSamples();
      }
    }

    throwIfAborted(signal);
    onProgress?.({
      phase: "encoding",
      sample: totalSamples,
      totalSamples,
      fraction: 1,
    });

    let blob: Blob;
    let dataUrl: string | undefined;

    if (format === "exr") {
      blob = await encodeHdrExr(host, width, height);
    } else {
      const canvas = (host.getCanvas ? host.getCanvas() : host.renderer.domElement) as
        | CanvasLike
        | null
        | undefined;
      const encoded = await encodeRasterCanvas(canvas, format, { quality });
      blob = encoded.blob;
      dataUrl = encoded.dataUrl;
    }

    throwIfAborted(signal);
    onProgress?.({
      phase: "complete",
      sample: totalSamples,
      totalSamples,
      fraction: 1,
    });

    const durationMs = Math.max(0, Math.round(nowMs() - startedAt));
    return {
      blob,
      ...(dataUrl !== undefined ? { dataUrl } : {}),
      width,
      height,
      format,
      samples: totalSamples,
      filename,
      durationMs,
    };
  } finally {
    if (sizeChanged) {
      host.setSize(origSize.width, origSize.height, origSize.pixelRatio);
    }
    if (cameraPoseChanged && origCameraPose && host.applyCameraPose) {
      await host.applyCameraPose(origCameraPose);
    }
    if (cameraProjectionChanged && perspectiveCam) {
      if (origAspect !== null) perspectiveCam.aspect = origAspect;
      if (origFov !== null) perspectiveCam.fov = origFov;
      perspectiveCam.updateProjectionMatrix();
    }
    if (atmosphereChanged && host.applyAtmosphere) {
      await host.applyAtmosphere(origAtmosphere);
    }
    if (backendChanged && host.applyBackend) {
      await host.applyBackend(origBackendId);
    }
  }
}
