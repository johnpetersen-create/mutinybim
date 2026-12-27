/**
 * Hardware-adaptive resource budgets for 2D sheets, 3D WebGL, and caches.
 *
 * Classifies the host machine into three deterministic tiers (`constrained`,
 * `standard`, `workstation`) from live browser signals — V8 per-tab heap cap
 * (`performance.memory.jsHeapSizeLimit`), approximate RAM (`navigator.deviceMemory`),
 * logical CPU cores, and WebGL renderer/texture limits — so 16 GB laptops with
 * a ~1.1 GB Chrome tab cap automatically stay lean while 32–64 GB workstations
 * with discrete or Apple Silicon GPUs get full sharpness and warmer caches.
 */

export type DeviceTier = "constrained" | "standard" | "workstation";

export interface DeviceCapabilitySignals {
  readonly jsHeapSizeLimitBytes: number | null;
  readonly deviceMemoryGb: number | null;
  readonly hardwareConcurrency: number | null;
  readonly gpuRenderer: string | null;
  readonly isSoftwareGpu: boolean;
  readonly maxTextureSize: number | null;
}

export interface DeviceResourceBudgets {
  readonly tier: DeviceTier;
  /**
   * The graphics card can draw a walk Realistic, with pictures of real
   * materials. Not a matter of `tier`: a browser that gives a tab little memory
   * says nothing about the card, and a walk leaves out what a slow one can't do.
   */
  readonly realPictures: boolean;
  /** Max whole-sheet PDF raster pixels before switching to viewport-cropped tiling. */
  readonly printedPdfWholePagePixels: number;
  /** Hard pixel-area cap on any single sheet PDF raster canvas. */
  readonly printedPdfMaxPixels: number;
  /** Max DPR passed to pdf.js sheet rasterization. */
  readonly printedPdfMaxDpr: number;
  /** Delay before unloading linked 3D Fragments models while on pure 2D sheets/schedules. */
  readonly idle3dSuspendMs: number;
  /** Max linked-model 2D vector cuts retained in tab memory. */
  readonly viewBackgroundCacheMax: number;
  /** Max distinct cuts eagerly warmed in background (0 = on-demand only). */
  readonly viewBackgroundWarmMax: number;
  /** Default max pixel ratio for the 3D WebGL renderer. */
  readonly viewer3dMaxDpr: number;
  /** Default directional shadow map size in px for standard quality. */
  readonly viewer3dShadowMapSize: number;
  /** Max cached plan-text CanvasTextures in ModelViewer3D. */
  readonly viewer3dPlanTextTexturesMax: number;
  /** Painted texture pixels (materials/painting.ts in the kernel) kept at full size; past it, new ones are drawn smaller. */
  readonly viewer3dPaintPixelsMax: number;
  /** Heap ratio (`usedJSHeapSize / jsHeapSizeLimit`) that triggers proactive cache pruning. */
  readonly heapPressureThreshold: number;
}

export interface HeapUtilization {
  readonly usedBytes: number;
  readonly limitBytes: number;
  readonly ratio: number;
}

const GIB = 1024 * 1024 * 1024;
const INTEGRATED_WEAK_GPU_RE = /\b(intel\(r\)\s*(uhd|hd|iris)|microsoft basic render|llvmpipe|swiftshader|mesa\s+offscreen|software)\b/i;

const TIER_BUDGETS: Readonly<Record<DeviceTier, DeviceResourceBudgets>> = {
  constrained: {
    tier: "constrained",
    realPictures: false,
    printedPdfWholePagePixels: 6_000_000,
    printedPdfMaxPixels: 12_000_000,
    printedPdfMaxDpr: 1.5,
    idle3dSuspendMs: 15_000,
    viewBackgroundCacheMax: 8,
    viewBackgroundWarmMax: 0,
    viewer3dMaxDpr: 1.25,
    viewer3dShadowMapSize: 1024,
    viewer3dPlanTextTexturesMax: 128,
    viewer3dPaintPixelsMax: 16_000_000,
    heapPressureThreshold: 0.72,
  },
  standard: {
    tier: "standard",
    realPictures: true,
    printedPdfWholePagePixels: 12_000_000,
    printedPdfMaxPixels: 24_000_000,
    printedPdfMaxDpr: 2,
    idle3dSuspendMs: 60_000,
    viewBackgroundCacheMax: 16,
    viewBackgroundWarmMax: 6,
    viewer3dMaxDpr: 1.5,
    viewer3dShadowMapSize: 2048,
    viewer3dPlanTextTexturesMax: 256,
    viewer3dPaintPixelsMax: 48_000_000,
    heapPressureThreshold: 0.78,
  },
  workstation: {
    tier: "workstation",
    realPictures: true,
    printedPdfWholePagePixels: 16_000_000,
    printedPdfMaxPixels: 28_000_000,
    printedPdfMaxDpr: 3,
    idle3dSuspendMs: 180_000,
    viewBackgroundCacheMax: 32,
    viewBackgroundWarmMax: 16,
    viewer3dMaxDpr: 2,
    viewer3dShadowMapSize: 2048,
    viewer3dPlanTextTexturesMax: 512,
    viewer3dPaintPixelsMax: 96_000_000,
    heapPressureThreshold: 0.85,
  },
};

export function budgetsForTier(tier: DeviceTier): DeviceResourceBudgets {
  return TIER_BUDGETS[tier];
}

export function classifyDeviceTier(signals: DeviceCapabilitySignals): DeviceTier {
  if (signals.isSoftwareGpu) return "constrained";
  // Chromium sets jsHeapSizeLimit to ~1.1-2.2 GB on 16 GB machines (or under memory pressure) vs ~4.0-4.2 GB on 32-64 GB machines.
  if (signals.jsHeapSizeLimitBytes !== null && signals.jsHeapSizeLimitBytes <= 2.2 * GIB) {
    return "constrained";
  }
  if (signals.deviceMemoryGb !== null && signals.deviceMemoryGb <= 4) {
    return "constrained";
  }
  if (signals.maxTextureSize !== null && signals.maxTextureSize <= 4096) {
    return "constrained";
  }
  const weakIntegrated = signals.gpuRenderer !== null && INTEGRATED_WEAK_GPU_RE.test(signals.gpuRenderer);
  if (weakIntegrated && (signals.jsHeapSizeLimitBytes === null || signals.jsHeapSizeLimitBytes <= 2.8 * GIB)) {
    return "constrained";
  }
  const bigHeap = signals.jsHeapSizeLimitBytes !== null && signals.jsHeapSizeLimitBytes >= 3.8 * GIB;
  const enoughRam = signals.deviceMemoryGb === null || signals.deviceMemoryGb >= 8;
  const enoughCores = signals.hardwareConcurrency === null || signals.hardwareConcurrency >= 8;
  if (bigHeap && enoughRam && enoughCores && !weakIntegrated) {
    return "workstation";
  }
  return "standard";
}

/** Whether there is a real graphics card with room for them. What can't be read is taken to be fine. */
export function drawsRealPictures({ isSoftwareGpu, maxTextureSize, deviceMemoryGb }: DeviceCapabilitySignals): boolean {
  return !isSoftwareGpu && (maxTextureSize ?? Infinity) > 4096 && (deviceMemoryGb ?? Infinity) > 4;
}

/** What this machine gets: its tier's budgets, and what its graphics card can draw. */
export function budgetsForDevice(signals: DeviceCapabilitySignals): DeviceResourceBudgets {
  return { ...budgetsForTier(classifyDeviceTier(signals)), realPictures: drawsRealPictures(signals) };
}

interface PerformanceMemoryLike {
  readonly jsHeapSizeLimit?: number;
  readonly usedJSHeapSize?: number;
}

function readPerformanceMemory(): PerformanceMemoryLike | null {
  if (typeof performance === "undefined") return null;
  const mem = (performance as unknown as { memory?: PerformanceMemoryLike }).memory;
  if (!mem || typeof mem !== "object") return null;
  return mem;
}

export function currentHeapUtilization(): HeapUtilization | null {
  const mem = readPerformanceMemory();
  if (!mem) return null;
  const used = mem.usedJSHeapSize;
  const limit = mem.jsHeapSizeLimit;
  if (typeof used !== "number" || typeof limit !== "number" || !Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) {
    return null;
  }
  return { usedBytes: used, limitBytes: limit, ratio: used / limit };
}

export interface GpuProbeInput {
  readonly renderer?: string | null;
  readonly isSoftwareGpu?: boolean;
  readonly maxTextureSize?: number | null;
}

export function probeBrowserDeviceSignals(gpu?: GpuProbeInput): DeviceCapabilitySignals {
  const mem = readPerformanceMemory();
  const limit = typeof mem?.jsHeapSizeLimit === "number" && Number.isFinite(mem.jsHeapSizeLimit) && mem.jsHeapSizeLimit > 0 ? mem.jsHeapSizeLimit : null;
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }) : null;
  const deviceMemoryGb = typeof nav?.deviceMemory === "number" && Number.isFinite(nav.deviceMemory) && nav.deviceMemory > 0 ? nav.deviceMemory : null;
  const hardwareConcurrency =
    typeof nav?.hardwareConcurrency === "number" && Number.isFinite(nav.hardwareConcurrency) && nav.hardwareConcurrency > 0
      ? nav.hardwareConcurrency
      : null;
  return {
    jsHeapSizeLimitBytes: limit,
    deviceMemoryGb,
    hardwareConcurrency,
    gpuRenderer: gpu?.renderer ?? null,
    isSoftwareGpu: gpu?.isSoftwareGpu ?? false,
    maxTextureSize: typeof gpu?.maxTextureSize === "number" && Number.isFinite(gpu.maxTextureSize) ? gpu.maxTextureSize : null,
  };
}

let lastGpuProbe: GpuProbeInput | undefined;
let cachedBudgets: DeviceResourceBudgets | null = null;
const budgetListeners = new Set<(budgets: DeviceResourceBudgets) => void>();

/** Current hardware-adaptive budgets for this browser tab. */
export function getDeviceBudgets(): DeviceResourceBudgets {
  if (!cachedBudgets) {
    cachedBudgets = budgetsForDevice(probeBrowserDeviceSignals(lastGpuProbe));
  }
  return cachedBudgets;
}

/** Update budgets once WebGL reports the active GPU renderer / max texture size. */
export function updateDeviceGpuProfile(gpu: GpuProbeInput): DeviceResourceBudgets {
  lastGpuProbe = gpu;
  const next = budgetsForDevice(probeBrowserDeviceSignals(gpu));
  const changed = cachedBudgets?.tier !== next.tier || cachedBudgets.realPictures !== next.realPictures;
  cachedBudgets = next;
  if (changed) {
    for (const listener of budgetListeners) listener(next);
  }
  return next;
}

export function subscribeDeviceBudgets(listener: (budgets: DeviceResourceBudgets) => void): () => void {
  budgetListeners.add(listener);
  return () => {
    budgetListeners.delete(listener);
  };
}

/** Test helper: override or reset the detected device tier. */
export function setDeviceTierOverrideForTests(tier: DeviceTier | null): void {
  lastGpuProbe = undefined;
  cachedBudgets = tier ? budgetsForTier(tier) : null;
  if (cachedBudgets) {
    for (const listener of budgetListeners) listener(cachedBudgets);
  }
}
