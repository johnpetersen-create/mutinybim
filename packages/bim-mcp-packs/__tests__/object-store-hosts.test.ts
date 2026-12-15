/** @jest-environment node */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localDrawingSetToolsHost, localRenderToolsHost } from "../src/drawings/local";
import { localCutSheets } from "../src/library/local";
import { localViewToolsHost } from "../src/views/local";

test("drawing sets and views load the same image from a linked folder and refuse links inside it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "local-images-"));
  try {
    const volume = path.join(dir, "volume");
    await mkdir(volume);
    await writeFile(path.join(volume, "fan.png"), "original");
    await symlink(volume, path.join(dir, "images"), "junction");
    await symlink("fan.png", path.join(volume, "other.png"));
    for (const host of [localDrawingSetToolsHost(dir), localViewToolsHost(dir)]) {
      const images = host.sheetImages({}, "p");
      expect(Buffer.from(await images.load("fan.png")).toString()).toBe("original");
      await expect(images.load("other.png")).rejects.toMatchObject({ _tag: "ObjectStoreUnavailable" });
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a retried project file keeps its original bytes, while duplicate sheet prints fail", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "local-render-"));
  try {
    const host = localRenderToolsHost(dir);
    const save = (text: string) => host.storeProjectFile({}, "p", "view.png", Buffer.from(text), "image/png");
    const saved = await save("first");
    expect(await save("second")).toEqual({ ...saved, existed: true });
    expect(await readFile(new URL(saved.downloadUrl), "utf8")).toBe("first");

    const print = () => host.storeSheetPdf({}, "p", "plan.pdf", Buffer.from("plan"));
    await print();
    await expect(print()).rejects.toThrow("already stored");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a project cut sheet takes precedence and a read error cannot substitute a shared PDF", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "cut-sheets-"));
  try {
    const sheets = localCutSheets(dir);
    const read = () => sheets({}, "p", { fileId: "fan.pdf" });
    await writeFile(path.join(dir, "fan.pdf"), "shared");
    expect(Buffer.from((await read()).bytes).toString()).toBe("shared");
    await mkdir(path.join(dir, "p"));
    await writeFile(path.join(dir, "p/fan.pdf"), "project");
    expect(Buffer.from((await read()).bytes).toString()).toBe("project");
    await rm(path.join(dir, "p/fan.pdf"));
    await symlink("../fan.pdf", path.join(dir, "p/fan.pdf"));
    await expect(read()).rejects.toMatchObject({ _tag: "ObjectStoreUnavailable" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.each(["folder", "blocked path"])("a project cut sheet with a %s cannot fall back to a different PDF", async (problem) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cut-sheets-"));
  try {
    await writeFile(path.join(dir, "fan.pdf"), "shared");
    if (problem === "folder") await mkdir(path.join(dir, "p", "fan.pdf"), { recursive: true });
    else await writeFile(path.join(dir, "p"), "not a project folder");
    const read = localCutSheets(dir);
    await expect(read({}, "p", { fileId: "fan.pdf" })).rejects.toMatchObject({ _tag: "ObjectStoreUnavailable" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
