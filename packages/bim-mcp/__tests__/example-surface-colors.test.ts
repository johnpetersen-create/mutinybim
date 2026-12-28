/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildViewScene, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { hostDecidedApproval } from "../src/approvals";
import { callCore } from "../src/examples";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer } from "../src/local";
import { LOCAL_PROJECT_ID, LOCAL_SCHEMAS } from "../src/schemas";
import type { ScriptRenderedImage } from "../src/host";
import { renderScriptRequests } from "../src/scripts/render-images";
import { createBimToolServer } from "../src/server";
import { decodePng } from "../testing/render-files";
import { withSuiteRunner } from "../testing/local-runner";

const repoRoot = resolve(__dirname, "../../..");
const runner = withSuiteRunner(repoRoot);

describe("surface-colors through the core tools", () => {
  let model: ModelState;
  let views: [string, string];
  let sheet: ScriptRenderedImage;

  const modelId = "surface-colors";
  const input = { model_id: modelId, project_id: LOCAL_PROJECT_ID, script: { source: KIT_EXAMPLE_SOURCES[modelId] } };
  const models = startInMemoryModelServer();
  const client = new Client({ name: modelId, version: "1.0.0" });
  const host = createLocalHost({ server: models, repoRoot, runner });

  beforeAll(async () => {
    installFirstPartyAddOns();
    await models.seed({ modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    const server = createBimToolServer({
      schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE,
      host: {
        ...host, approvals: hostDecidedApproval,
        // Render these two walls with the worker's renderer directly. The separate
        // process and its byte parity are checked in render-views-apart.test.ts.
        async renderImages(_extra, _args, preview, requests) {
          const images = await renderScriptRequests(preview, requests);
          sheet = images[0]!;
          return images;
        },
      },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    expect(await runner.availability()).toMatchObject({ ok: true });
  });

  beforeAll(async () => {
    const checked = await callCore(client, "bim_check_output", input);
    expect(checked.status).not.toBe("refused");
    expect(checked.findings ?? []).toEqual([]);
  });

  beforeAll(async () => {
    const preview = await callCore(client, "bim_run_script", input);
    expect(preview.status).toBe("previewed");
    const report = preview.report as { value: { views: [string, string]; walls: string[] } }[];
    expect(report[0]?.value.walls).toHaveLength(2);
    views = report[0]!.value.views;
    const { args } = preview.apply_with as { args: Record<string, unknown> };
    expect(await callCore(client, "bim_apply_output", args)).toMatchObject({ status: "saved" });
    model = (await models.head(modelId))!;
  });

  afterAll(async () => {
    host.dispose();
    await client.close();
    await models.close();
  });

  const fills = (id: string) => buildViewScene(model, id).scene.primitives.flatMap((p) => p.kind === "fill" ? [p] : []);

  it("renders both views on the preview sheet", () => {
    expect(views).toHaveLength(2);
    const { rgb, width, height } = decodePng(sheet.png, "opaque-rgba");
    const { min, max } = sheet.regionMm;
    // A-954 places the material view at (230, 300) mm and the gray view at (560, 300).
    // Check the centers of both frames, clear of the title block and annotations.
    const samples = (centerX: number) => {
      let red = 0, blue = 0, gray = 0;
      for (let y = 0; y < height; y++) {
        if (Math.abs(min.y + y * (max.y - min.y) / height - 300) > 75) continue;
        for (let x = 0; x < width; x++) {
          if (Math.abs(min.x + x * (max.x - min.x) / width - centerX) > 100) continue;
          const i = (y * width + x) * 3;
          const r = rgb[i]!, g = rgb[i + 1]!, b = rgb[i + 2]!;
          if (r > Math.max(b, g) + 40) red++;
          if (b > Math.max(r, g) + 40) blue++;
          if (r === g && g === b && r > 50 && r < 220) gray++;
        }
      }
      return { red, blue, gray };
    };
    const color = samples(230);
    expect(color.red).toBeGreaterThan(100);
    expect(color.blue).toBeGreaterThan(100);
    const gray = samples(560);
    expect(gray).toMatchObject({ red: 0, blue: 0 });
    expect(gray.gray).toBeGreaterThan(100);
  });

  it("prints the two walls in material colors", () => {
    const color = fills(views[0]);
    expect(color.length).toBeGreaterThan(0);
    expect(color.every((p) => p.color)).toBe(true);
  });

  it("keeps the walls distinct when printed in gray", () => {
    const gray = fills(views[1]);
    expect(gray.every((p) => p.color === undefined)).toBe(true);
    expect(new Set(gray.map((p) => p.grey.toFixed(3))).size).toBeGreaterThan(5);
  });
});
