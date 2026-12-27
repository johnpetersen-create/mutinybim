/**
 * @jest-environment node
 *
 * #2272: the local host's linked point clouds. A file is read only when its bytes match the digest it was linked
 * with; a link the host doesn't have, or a changed file, is said in the note and left out of the run.
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SCAN_SHOWCASE_LINK } from "@permitzip/bim-first-party/seed";
import { demoPointCloudLinks, localPointClouds } from "../src/local";

const REPO_ROOT = path.resolve(__dirname, "../../..");

it("sends the Showcase's synthetic scan, saying it is made up", async () => {
  const provider = localPointClouds(demoPointCloudLinks(REPO_ROOT));
  const got = await provider({}, "p", "m", true);
  expect(got.clouds.map((c) => [c.linkId, c.pointCount, c.synthetic])).toEqual([["showcase-scan", 16915, true]]);
  expect(got.note).toMatch(/synthetic/);
});

it("rechecks a same-size replacement before reusing a decoded scan and recovers when restored", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "scan-replace-"));
  try {
    const [demo] = demoPointCloudLinks(REPO_ROOT);
    if (!demo) throw new Error("Missing demo link");
    const file = path.join(dir, "room.las");
    copyFileSync(demo.file, file);
    const provider = localPointClouds([{ link: SCAN_SHOWCASE_LINK, file }]);
    expect((await provider({}, "p", "m", true)).clouds).toHaveLength(1);
    const replacement = readFileSync(file);
    replacement[0] = 0;
    writeFileSync(file, replacement);
    const changed = await provider({}, "p", "m", ["showcase-scan"]);
    expect(changed.clouds).toEqual([]);
    expect(changed.note).toMatch(/no longer matches the digest/);
    copyFileSync(demo.file, file);
    expect((await provider({}, "p", "m", true)).clouds).toHaveLength(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("names a link it doesn't have and refuses a file that no longer matches its digest", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "scan-link-"));
  try {
    const [demo] = demoPointCloudLinks(REPO_ROOT);
    const file = path.join(dir, "room.las");
    copyFileSync(demo!.file, file);
    writeFileSync(file, Buffer.from([0]), { flag: "a" });
    const provider = localPointClouds([{ link: SCAN_SHOWCASE_LINK, file }]);
    const got = await provider({}, "p", "m", ["showcase-scan", "other"]);
    expect(got.clouds).toEqual([]);
    expect(got.note).toMatch(/No point cloud is linked as other/);
    expect(got.note).toMatch(/no longer matches the digest/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("does not disclose the host file path when a linked scan is unavailable", async () => {
  const file = path.join(tmpdir(), "private-survey-folder", "missing.las");
  const provider = localPointClouds([{ link: SCAN_SHOWCASE_LINK, file }]);
  const got = await provider({}, "p", "m", true);
  expect(got.clouds).toEqual([]);
  expect(got.note).toContain("showcase-scan");
  expect(got.note).not.toContain("private-survey-folder");
  expect(got.note).not.toContain("missing.las");
});

it("keeps a linked scan scoped to the selected model and project even after caching", async () => {
  const demo = demoPointCloudLinks(REPO_ROOT)[0]!;
  const custom = { ...demo, link: { ...demo.link, id: "field-scan" } };
  const provider = localPointClouds([{ ...custom, target: { projectId: "p", modelId: "m" } }]);
  expect((await provider({}, "p", "m", true)).clouds).toHaveLength(1);
  expect(await provider({}, "p", "other", true)).toEqual({ clouds: [], note: null });
  expect(await provider({}, "other", "m", ["field-scan"])).toEqual({ clouds: [], note: "No point cloud is linked as field-scan here." });
  expect(await localPointClouds([custom])({}, "p", "m", true)).toEqual({ clouds: [], note: null });
});
