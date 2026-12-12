import {
  cameraPathDurationSec,
  sampleCameraPath,
  type CameraKeyframe,
  type CameraPath,
  type CameraPathEasing,
  type Point3MmTuple,
  type SampledCameraPose,
  type ViewAtmosphere,
} from "@permitzip/bim-kernel";

/**
 * Deterministic multi-keyframe camera flythrough recorder and saved-view
 * path builder for `ModelViewer3D`.
 *
 * Uses `sampleCameraPath` from `@permitzip/bim-kernel` to evaluate smooth
 * Catmull-Rom eye/target trajectories, FOV, and continuous solar/exposure
 * atmosphere transitions. Records WebM video via `canvas.captureStream(fps)` +
 * `MediaRecorder` (`video/webm;codecs=vp9` -> `video/webm`) when available, and
 * falls back cleanly to an ordered PNG data-URL frame sequence in headless /
 * non-MediaRecorder environments or when `mode: "frames"` is requested.
 */

const DEFAULT_FPS = 30;
const MIN_FPS = 10;
const MAX_FPS = 60;
const DEFAULT_SECONDS_PER_SEGMENT = 4;
const MIN_SECONDS_PER_SEGMENT = 0.25;
const MIN_FOV_DEG = 15;
const MAX_FOV_DEG = 110;
const DEFAULT_FOV_DEG = 45;

const PREFERRED_VIDEO_MIME_TYPES: readonly string[] = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

/** Single rendered frame entry produced in `"frames"` flythrough mode. */
export interface FlythroughFrame {
  readonly index: number;
  readonly timeSec: number;
  readonly dataUrl: string;
}

/** Progress event emitted after each rendered flythrough frame. */
export interface FlythroughProgress {
  readonly frameIndex: number;
  readonly frameCount: number;
  readonly timeSec: number;
  readonly fraction: number;
  readonly mode: "video" | "frames";
}

/** Output artifact returned by `recordCameraFlythrough`. */
export interface FlythroughResult {
  readonly mode: "video" | "frames";
  readonly blob?: Blob;
  readonly mimeType?: string;
  readonly frames?: readonly FlythroughFrame[];
  readonly frameCount: number;
  readonly durationSec: number;
  readonly fps: number;
}

/** Minimal camera pose snapshot used to restore host state after recording. */
export interface FlythroughCameraSnapshot {
  readonly eyeMm: Point3MmTuple;
  readonly targetMm: Point3MmTuple;
  readonly fovDeg?: number;
}

/**
 * Minimal structural host interface consumed by `recordCameraFlythrough`.
 * Compatible with both `ModelViewer3D` adapters and lightweight Node tests.
 */
export interface FlythroughHost {
  /** Apply a sampled camera pose (eyeMm, targetMm, fovDeg) for the active frame. */
  applyCameraPose(pose: SampledCameraPose): void | Promise<void>;
  /** Render the active frame to the canvas. */
  renderFrame(): void | Promise<void>;
  /** Return the HTMLCanvasElement backing the renderer. */
  getCanvas(): HTMLCanvasElement | null;
  /** Optional atmosphere applicator when keyframes define `ViewAtmosphere`. */
  applyAtmosphere?(atmosphere: ViewAtmosphere | undefined): void | Promise<void>;
  /** Optional camera pose reader for clean restore after recording or abort. */
  getCameraPose?(): FlythroughCameraSnapshot | null;
  /** Optional atmosphere reader for clean restore after recording or abort. */
  getAtmosphere?(): ViewAtmosphere | undefined;
  /** Optional viewport size reader when custom recording dimensions are passed. */
  getSize?(): { readonly width: number; readonly height: number; readonly pixelRatio: number };
  /** Optional viewport resize hook when custom recording dimensions are passed. */
  setSize?(width: number, height: number, pixelRatio?: number): void;
}

/** Saved 3D view shape accepted by `buildCameraPathFromViews`. */
export interface SavedViewCameraInput {
  readonly id: string;
  readonly name: string;
  readonly camera?: {
    readonly eye: { readonly x: number; readonly y: number; readonly z: number };
    readonly target: { readonly x: number; readonly y: number; readonly z: number };
    readonly fovDeg?: number;
  };
  readonly atmosphere?: ViewAtmosphere;
}

/** Options for `buildCameraPathFromViews`. */
export interface BuildCameraPathFromViewsOptions {
  readonly id?: string;
  readonly name?: string;
  readonly secondsPerSegment?: number;
  readonly fps?: number;
  readonly loop?: boolean;
  readonly easing?: CameraPathEasing;
}

interface StreamCapableCanvas {
  captureStream?: (frameRate?: number) => MediaStream;
  toDataURL?: (type?: string, quality?: number) => string;
}

function createAbortError(message = "Camera flythrough aborted"): Error {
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

function isFinitePoint(p: { readonly x: number; readonly y: number; readonly z: number }): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function clampFov(fovDeg: number | undefined): number {
  if (fovDeg === undefined || !Number.isFinite(fovDeg)) return DEFAULT_FOV_DEG;
  return Math.max(MIN_FOV_DEG, Math.min(MAX_FOV_DEG, fovDeg));
}

function resolveSupportedVideoMimeType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  if (typeof MediaRecorder.isTypeSupported !== "function") {
    return "video/webm";
  }
  for (const candidate of PREFERRED_VIDEO_MIME_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // Try next codec candidate
    }
  }
  return null;
}

function canRecordVideo(canvas: StreamCapableCanvas | null): {
  readonly supported: boolean;
  readonly mimeType: string | null;
} {
  if (!canvas || typeof canvas.captureStream !== "function") {
    return { supported: false, mimeType: null };
  }
  const mimeType = resolveSupportedVideoMimeType();
  return { supported: mimeType !== null, mimeType };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function sampleTimestampForFrame(
  startT: number,
  durationSec: number,
  frameIndex: number,
  frameCount: number,
  loop: boolean,
): number {
  if (durationSec <= 0 || frameCount <= 1) return startT;
  if (loop) {
    return startT + (frameIndex / frameCount) * durationSec;
  }
  return startT + (frameIndex / (frameCount - 1)) * durationSec;
}

/**
 * Convert an ordered list of saved 3D views (carrying `camera` eye/target/fov
 * and optional `atmosphere`) into a smooth multi-keyframe `CameraPath`.
 *
 * Views without a valid finite 3D `camera` are skipped. Returns `null` when
 * fewer than 2 valid camera views remain.
 */
export function buildCameraPathFromViews(
  views: readonly SavedViewCameraInput[],
  opts?: BuildCameraPathFromViewsOptions,
): CameraPath | null {
  const validViews = views.filter(
    (v): v is SavedViewCameraInput & { readonly camera: NonNullable<SavedViewCameraInput["camera"]> } =>
      Boolean(v.camera && isFinitePoint(v.camera.eye) && isFinitePoint(v.camera.target)),
  );

  if (validViews.length < 2) {
    return null;
  }

  const secondsPerSegment =
    opts?.secondsPerSegment !== undefined &&
    Number.isFinite(opts.secondsPerSegment) &&
    opts.secondsPerSegment > 0
      ? Math.max(MIN_SECONDS_PER_SEGMENT, opts.secondsPerSegment)
      : DEFAULT_SECONDS_PER_SEGMENT;

  const fps = Math.max(
    MIN_FPS,
    Math.min(
      MAX_FPS,
      Math.round(
        opts?.fps !== undefined && Number.isFinite(opts.fps) ? opts.fps : DEFAULT_FPS,
      ),
    ),
  );
  const loop = Boolean(opts?.loop ?? false);
  const easing: CameraPathEasing = opts?.easing ?? "smoothstep";

  const keyframes: CameraKeyframe[] = validViews.slice(0, 120).map((view, idx) => {
    const label = view.name.trim().slice(0, 120) || view.id.trim().slice(0, 120);
    return {
      timeSec: idx * secondsPerSegment,
      eyeMm: {
        x: view.camera.eye.x,
        y: view.camera.eye.y,
        z: view.camera.eye.z,
      },
      targetMm: {
        x: view.camera.target.x,
        y: view.camera.target.y,
        z: view.camera.target.z,
      },
      fovDeg: clampFov(view.camera.fovDeg),
      easing,
      ...(label ? { label } : {}),
      ...(view.atmosphere ? { atmosphere: view.atmosphere } : {}),
    };
  });

  const id = opts?.id?.trim().slice(0, 120) || "flythrough-views";
  const name = opts?.name?.trim().slice(0, 160) || "Saved Views Flythrough";

  return {
    id,
    name,
    fps,
    loop,
    keyframes,
  };
}

/**
 * Record a smooth camera flythrough along `path` using `sampleCameraPath`.
 *
 * Drives camera eye, target, FOV, and interpolated atmosphere for every frame.
 * Uses `canvas.captureStream(fps)` + `MediaRecorder` (`video/webm;codecs=vp9`
 * -> `video/webm`) in `"auto"` / `"video"` mode when supported by the browser,
 * and falls back cleanly to an ordered PNG data-URL `"frames"` sequence when
 * `MediaRecorder` is unavailable or `mode: "frames"` is explicitly requested.
 */
export async function recordCameraFlythrough(
  host: FlythroughHost,
  path: CameraPath,
  opts?: {
    readonly mode?: "auto" | "video" | "frames";
    readonly width?: number;
    readonly height?: number;
    readonly onProgress?: (p: FlythroughProgress) => void;
    readonly signal?: AbortSignal;
  },
): Promise<FlythroughResult> {
  const signal = opts?.signal;
  const onProgress = opts?.onProgress;
  const requestedMode = opts?.mode ?? "auto";

  const fps = Math.max(
    1,
    Math.round(Number.isFinite(path.fps) && path.fps > 0 ? path.fps : DEFAULT_FPS),
  );
  const durationSec = cameraPathDurationSec(path);
  const startT = path.keyframes[0]?.timeSec ?? 0;
  const frameCount = durationSec > 0 ? Math.max(1, Math.round(durationSec * fps)) : 1;

  const origSize = host.getSize ? host.getSize() : null;
  const origCameraPose = host.getCameraPose ? host.getCameraPose() : null;
  const origAtmosphere = host.getAtmosphere ? host.getAtmosphere() : undefined;

  let sizeChanged = false;
  let cameraChanged = false;
  let atmosphereChanged = false;
  let activeStream: MediaStream | null = null;
  let activeRecorder: MediaRecorder | null = null;

  try {
    throwIfAborted(signal);

    if (
      host.setSize &&
      opts?.width !== undefined &&
      opts?.height !== undefined &&
      Number.isFinite(opts.width) &&
      Number.isFinite(opts.height) &&
      opts.width > 0 &&
      opts.height > 0
    ) {
      host.setSize(Math.round(opts.width), Math.round(opts.height), 1);
      sizeChanged = true;
    }

    const canvas = host.getCanvas() as StreamCapableCanvas | null;
    const videoCap = requestedMode === "frames"
      ? { supported: false, mimeType: null }
      : canRecordVideo(canvas);
    const resolvedMode: "video" | "frames" = videoCap.supported ? "video" : "frames";

    if (resolvedMode === "video" && canvas?.captureStream && videoCap.mimeType) {
      const mimeType = videoCap.mimeType;
      const stream = canvas.captureStream(fps);
      activeStream = stream;

      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream, { mimeType });
      activeRecorder = recorder;

      const stopped = new Promise<void>((resolve, reject) => {
        recorder.ondataavailable = (event: BlobEvent) => {
          if (event.data && event.data.size > 0) {
            chunks.push(event.data);
          }
        };
        recorder.onstop = () => resolve();
        recorder.onerror = () => reject(new Error("MediaRecorder encountered an encoding error."));
      });

      const frameIntervalMs = Math.max(1, Math.round(1000 / fps));
      recorder.start();

      for (let i = 0; i < frameCount; i += 1) {
        throwIfAborted(signal);
        const tSec = sampleTimestampForFrame(startT, durationSec, i, frameCount, path.loop);
        const pose = sampleCameraPath(path, tSec);

        await host.applyCameraPose(pose);
        cameraChanged = true;

        if (pose.atmosphere !== undefined && host.applyAtmosphere) {
          await host.applyAtmosphere(pose.atmosphere);
          atmosphereChanged = true;
        }

        await host.renderFrame();
        onProgress?.({
          frameIndex: i,
          frameCount,
          timeSec: pose.timeSec,
          fraction: (i + 1) / frameCount,
          mode: "video",
        });

        await sleepMs(frameIntervalMs);
      }

      throwIfAborted(signal);
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
      await stopped;

      const blob = new Blob(chunks, { type: mimeType });
      return {
        mode: "video",
        blob,
        mimeType,
        frameCount,
        durationSec,
        fps,
      };
    }

    // Headless / fallback ordered PNG data-URL frame sequence mode.
    const frames: FlythroughFrame[] = [];

    for (let i = 0; i < frameCount; i += 1) {
      throwIfAborted(signal);
      const tSec = sampleTimestampForFrame(startT, durationSec, i, frameCount, path.loop);
      const pose = sampleCameraPath(path, tSec);

      await host.applyCameraPose(pose);
      cameraChanged = true;

      if (pose.atmosphere !== undefined && host.applyAtmosphere) {
        await host.applyAtmosphere(pose.atmosphere);
        atmosphereChanged = true;
      }

      await host.renderFrame();

      const dataUrl =
        canvas && typeof canvas.toDataURL === "function"
          ? canvas.toDataURL("image/png")
          : "";
      frames.push({
        index: i,
        timeSec: pose.timeSec,
        dataUrl,
      });

      onProgress?.({
        frameIndex: i,
        frameCount,
        timeSec: pose.timeSec,
        fraction: (i + 1) / frameCount,
        mode: "frames",
      });
    }

    return {
      mode: "frames",
      frames,
      frameCount,
      durationSec,
      fps,
    };
  } finally {
    if (activeRecorder && activeRecorder.state !== "inactive") {
      try {
        activeRecorder.stop();
      } catch {
        // Ignore recorder teardown errors on abort
      }
    }
    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stream track teardown errors
        }
      }
    }
    if (sizeChanged && origSize && host.setSize) {
      host.setSize(origSize.width, origSize.height, origSize.pixelRatio);
    }
    if (cameraChanged && origCameraPose) {
      await host.applyCameraPose({
        timeSec: startT,
        eyeMm: origCameraPose.eyeMm,
        targetMm: origCameraPose.targetMm,
        fovDeg: origCameraPose.fovDeg ?? DEFAULT_FOV_DEG,
      });
    }
    if (atmosphereChanged && host.applyAtmosphere) {
      await host.applyAtmosphere(origAtmosphere);
    }
  }
}
