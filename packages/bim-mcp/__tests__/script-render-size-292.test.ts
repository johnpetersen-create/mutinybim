/**
 * @jest-environment node
 *
 * A script picture's pixel size (#292). With only `maxPx: 1024` a small drawing came back 375 x 234 px:
 * `maxPx` is a ceiling and the default 150 dpi decided the size. `longEdgePx` asks for a size, and
 * `sizedBy` says which setting decided it. Regions here are 60 x 30 mm of paper: 2.362 x 1.181 in.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { defineScript, documents, markups, parseScriptOutput, runScript, sliceModel, type ScriptContext, type ScriptRenderRequest } from "@permitzip/bim-script";
import { renderScriptRequests } from "../src/scripts/render-images";

const model = createShowcaseDemoModel("render-size-292");
const WIDE = { min: { x: 100, y: 100 }, max: { x: 160, y: 130 } };
const TALL = { min: { x: 100, y: 100 }, max: { x: 130, y: 160 } };

async function run(body: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "check", reads: { kinds: ["sheet"] }, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "render-size-292" });
}
async function requests(body: (ctx: ScriptContext) => void): Promise<readonly ScriptRenderRequest[]> {
  const output = parseScriptOutput(JSON.parse(JSON.stringify(await run(body))));
  if (output.kind !== "edits") throw new Error(`expected renders: ${JSON.stringify(output)}`);
  return output.renders ?? [];
}

type Size = Pick<ScriptRenderRequest, "dpi" | "maxPx" | "longEdgePx">;
async function draw(size: Size, regionMm: typeof WIDE | null = WIDE) {
  const [req] = await requests((ctx) => void documents.renderSheet(ctx, "M-101", { ...(regionMm ? { regionMm } : {}), ...size }));
  const [image] = await renderScriptRequests(model, [req!]);
  // What the PNG itself says, not only what the answer reports.
  expect([image!.png.readUInt32BE(16), image!.png.readUInt32BE(20)]).toEqual([image!.widthPx, image!.heightPx]);
  return { w: image!.widthPx, h: image!.heightPx, dpi: image!.dpi, sizedBy: image!.sizedBy };
}

describe("script picture size", () => {
  it("maxPx alone is a ceiling: a small region stays at the default 150 dpi, and raising dpi grows it to the ceiling", async () => {
    expect(await draw({ maxPx: 1024 })).toEqual({ w: 354, h: 177, dpi: 150, sizedBy: "dpi" });
    expect(await draw({})).toEqual({ w: 354, h: 177, dpi: 150, sizedBy: "dpi" });
    expect(await draw({ maxPx: 800, dpi: 400 })).toMatchObject({ w: 800, h: 400, sizedBy: "max_px" });
  });

  it("a whole sheet still stops at 1800 px by default, and says the ceiling did it", async () => {
    const sheet = await draw({}, null);
    expect(Math.max(sheet.w, sheet.h)).toBe(1800);
    expect(sheet).toMatchObject({ sizedBy: "max_px" });
    expect(sheet.dpi).toBeLessThan(150);
  });

  it("honors portrait pixel ceilings even when width rounds up before rasterization", async () => {
    // Fitting this at rounded width 3 instead of height 260 would give 300 px.
    const narrow = { min: { x: 30, y: 20 }, max: { x: 34, y: 420 } };
    expect(await draw({ maxPx: 260 }, narrow)).toMatchObject({ h: 260, sizedBy: "max_px" });
    expect(await draw({ longEdgePx: 800, maxPx: 260 }, narrow)).toMatchObject({ h: 260, sizedBy: "max_px" });
    // The old width-first path also overshoots the 2400 px hard ceiling at 27 × 90.
    const tall = { min: { x: 30, y: 20 }, max: { x: 35, y: 470 } };
    expect(await draw({ dpi: 400, maxPx: 2400 }, tall)).toMatchObject({ h: 2400, sizedBy: "max_px" });
    const slim = { min: { x: 30, y: 20 }, max: { x: 33, y: 520 } };
    expect(await draw({}, slim)).toMatchObject({ h: 1800, sizedBy: "max_px" });
  });

  it("longEdgePx sets the longest side, wide or tall, and keeps the region's shape", async () => {
    // 800 px / 2.362 in = 338.7 dpi.
    expect(await draw({ longEdgePx: 800 })).toEqual({ w: 800, h: 400, dpi: 339, sizedBy: "long_edge_px" });
    expect(await draw({ longEdgePx: 800 }, TALL)).toEqual({ w: 400, h: 800, dpi: 339, sizedBy: "long_edge_px" });
    // Above the default 1800 ceiling, which belongs to maxPx, up to the 2400 limit.
    const sheet = await draw({ longEdgePx: 2400 }, null);
    expect(Math.max(sheet.w, sheet.h)).toBe(2400);
  });

  it("longEdgePx stops at 400 dpi and under a maxPx given with it", async () => {
    expect(await draw({ longEdgePx: 2000 })).toEqual({ w: 945, h: 473, dpi: 400, sizedBy: "dpi_limit" });
    expect(await draw({ longEdgePx: 800, maxPx: 600 })).toMatchObject({ w: 600, h: 300, sizedBy: "max_px" });
  });

  it("refuses dpi with longEdgePx, in the kit and in a stored output", async () => {
    await expect(requests((ctx) => void documents.renderSheet(ctx, "M-101", { dpi: 200, longEdgePx: 800 }))).rejects.toThrow("Give dpi or longEdgePx, not both");
    const stored = JSON.parse(JSON.stringify(await run((ctx) => void documents.renderSheet(ctx, "M-101", { dpi: 200 }))));
    const [req] = stored.renders;
    const output = (extra: object) => ({ ...stored, renders: [{ ...req, ...extra }] });
    expect(() => parseScriptOutput(output({ longEdgePx: 800 }))).toThrow(/not both/);
    expect(() => parseScriptOutput(output({ dpi: undefined, longEdgePx: 2401 }))).toThrow();
  });

  it("markup pictures keep their own defaults, and take a long edge instead", async () => {
    const [plain, sized] = await requests((ctx) => {
      markups.renderSheet(ctx, "M-101", {});
      markups.renderSheet(ctx, "M-101", { longEdgePx: 1200 });
    });
    expect(plain).toMatchObject({ dpi: 150, maxPx: 1800 });
    expect(sized).toMatchObject({ longEdgePx: 1200 });
    expect(sized).not.toHaveProperty("dpi");
  });
});
