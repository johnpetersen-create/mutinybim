import {
  budgetsForDevice,
  budgetsForTier,
  classifyDeviceTier,
  setDeviceTierOverrideForTests,
  getDeviceBudgets,
} from "../src/device-profile";

const GIB = 1024 * 1024 * 1024;

describe("device-profile hardware-adaptive tiers", () => {
  afterEach(() => {
    setDeviceTierOverrideForTests(null);
  });

  it("classifies 16 GB laptops with ~1.1 GB Chrome heap cap as constrained", () => {
    const tier = classifyDeviceTier({
      jsHeapSizeLimitBytes: 1.1 * GIB,
      deviceMemoryGb: 8,
      hardwareConcurrency: 12,
      gpuRenderer: "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)",
      isSoftwareGpu: false,
      maxTextureSize: 16384,
    });
    expect(tier).toBe("constrained");
    const budgets = budgetsForTier(tier);
    expect(budgets.printedPdfWholePagePixels).toBe(6_000_000);
    expect(budgets.printedPdfMaxPixels).toBe(12_000_000);
    expect(budgets.viewBackgroundWarmMax).toBe(0);
    expect(budgets.idle3dSuspendMs).toBe(15_000);
    expect(budgets.viewer3dShadowMapSize).toBe(1024);
  });

  it("draws a walk with real materials on a laptop whose browser gives a tab little memory, and not without the graphics for it", () => {
    const laptop = {
      jsHeapSizeLimitBytes: 1.1 * GIB, deviceMemoryGb: 8, hardwareConcurrency: 12,
      gpuRenderer: "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)", isSoftwareGpu: false, maxTextureSize: 16384,
    };
    expect(budgetsForDevice(laptop)).toEqual({ ...budgetsForTier("constrained"), realPictures: true });
    for (const less of [{ isSoftwareGpu: true }, { maxTextureSize: 4096 }, { deviceMemoryGb: 4 }]) {
      expect(budgetsForDevice({ ...laptop, ...less }).realPictures).toBe(false);
    }
    // A browser that doesn't say how much memory there is.
    expect(budgetsForDevice({ ...laptop, jsHeapSizeLimitBytes: null, deviceMemoryGb: null }).realPictures).toBe(true);
  });

  it("classifies software WebGL renderers as constrained even on big-RAM hosts", () => {
    expect(
      classifyDeviceTier({
        jsHeapSizeLimitBytes: 4.2 * GIB,
        deviceMemoryGb: 8,
        hardwareConcurrency: 16,
        gpuRenderer: "Google SwiftShader",
        isSoftwareGpu: true,
        maxTextureSize: 8192,
      }),
    ).toBe("constrained");
  });

  it("classifies low-RAM (<=4 GB) or small-texture GPUs as constrained", () => {
    expect(
      classifyDeviceTier({
        jsHeapSizeLimitBytes: 3.0 * GIB,
        deviceMemoryGb: 4,
        hardwareConcurrency: 8,
        gpuRenderer: "NVIDIA GeForce GTX 1650",
        isSoftwareGpu: false,
        maxTextureSize: 16384,
      }),
    ).toBe("constrained");
    expect(
      classifyDeviceTier({
        jsHeapSizeLimitBytes: 3.0 * GIB,
        deviceMemoryGb: 8,
        hardwareConcurrency: 8,
        gpuRenderer: "Old GPU",
        isSoftwareGpu: false,
        maxTextureSize: 4096,
      }),
    ).toBe("constrained");
  });

  it("classifies 32-64 GB Apple Silicon / discrete-GPU workstations as workstation", () => {
    const tier = classifyDeviceTier({
      jsHeapSizeLimitBytes: 4.2 * GIB,
      deviceMemoryGb: 8,
      hardwareConcurrency: 14,
      gpuRenderer: "ANGLE (Apple, Apple M3 Max)",
      isSoftwareGpu: false,
      maxTextureSize: 16384,
    });
    expect(tier).toBe("workstation");
    const budgets = budgetsForTier(tier);
    expect(budgets.printedPdfMaxPixels).toBe(28_000_000);
    expect(budgets.printedPdfMaxDpr).toBe(3);
    expect(budgets.viewBackgroundWarmMax).toBe(16);
    expect(budgets.idle3dSuspendMs).toBe(180_000);
    expect(budgets.viewer3dMaxDpr).toBe(2);
  });

  it("defaults to standard when browser memory telemetry is absent (e.g. Safari/Firefox)", () => {
    expect(
      classifyDeviceTier({
        jsHeapSizeLimitBytes: null,
        deviceMemoryGb: null,
        hardwareConcurrency: 8,
        gpuRenderer: "Apple GPU",
        isSoftwareGpu: false,
        maxTextureSize: 16384,
      }),
    ).toBe("standard");
  });

  it("supports test overrides cleanly", () => {
    setDeviceTierOverrideForTests("constrained");
    expect(getDeviceBudgets().tier).toBe("constrained");
    setDeviceTierOverrideForTests("workstation");
    expect(getDeviceBudgets().tier).toBe("workstation");
  });
});
