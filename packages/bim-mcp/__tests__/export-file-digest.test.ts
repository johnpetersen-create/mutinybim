/**
 * @jest-environment node
 *
 * #3581 Step 1: MCP export records dual-write `digest: "sha384:<hex>"`
 * alongside legacy `sha256` for one transition release, while `exportFileDigest`
 * prefers `digest` and falls back cleanly to legacy `sha256`-only records.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONTENT_DIGEST_RE, DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptExportRequest } from "@permitzip/bim-script";
import type { ScriptExportedFile } from "../src/host";
import { localScriptFileExporter } from "../src/local/export-files";
import { exportedFileFields } from "../src/scripts/deferred-export";
import { exportFileDigest, exportScriptRequests, type ExportArtifactToPersist } from "../src/scripts/export-files";

function fixtureModel(): ModelState {
  let model: ModelState = {
    modelId: "export-digest-test",
    revision: asRevision(5),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const cmds: readonly Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "add_architecture",
      levelId: "L1",
      openings: [],
      rooms: [],
      casework: [],
      walls: [{ wallId: "wall-1", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200, heightMm: 3000, wallType: "Generic" }],
    },
    { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "Floor Plan" },
  ];
  for (const cmd of cmds) {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  }
  return model;
}

describe("exportFileDigest (#3581)", () => {
  const sha384 = `sha384:${"a".repeat(96)}`;
  const sha512 = `sha512:${"b".repeat(128)}`;
  const bareSha256 = "c".repeat(64);
  const prefixedSha256 = `sha256:${bareSha256}`;

  it("prefers valid `digest` over legacy `sha256`", () => {
    expect(exportFileDigest({ digest: sha384, sha256: bareSha256 })).toBe(sha384);
    expect(exportFileDigest({ digest: sha512, sha256: bareSha256 })).toBe(sha512);
    expect(exportFileDigest({ digest: prefixedSha256, sha256: "d".repeat(64) })).toBe(prefixedSha256);
    expect(exportFileDigest({ digest: sha384 })).toBe(sha384);
  });

  it("falls back to legacy `sha256` (bare or prefixed) when `digest` is absent or null", () => {
    expect(exportFileDigest({ sha256: bareSha256 })).toBe(prefixedSha256);
    expect(exportFileDigest({ digest: undefined, sha256: bareSha256 })).toBe(prefixedSha256);
    expect(exportFileDigest({ digest: null, sha256: bareSha256 })).toBe(prefixedSha256);
    expect(exportFileDigest({ sha256: prefixedSha256 })).toBe(prefixedSha256);
  });

  it("fails closed (returns null) when `digest` is present but malformed rather than downgrading to `sha256`", () => {
    expect(exportFileDigest({ digest: "", sha256: bareSha256 })).toBeNull();
    expect(exportFileDigest({ digest: "md5:" + "a".repeat(32), sha256: bareSha256 })).toBeNull();
    expect(exportFileDigest({ digest: "sha384:short", sha256: bareSha256 })).toBeNull();
    expect(exportFileDigest({ digest: "sha384:" + "A".repeat(96), sha256: bareSha256 })).toBeNull();
    expect(exportFileDigest({ sha256: "not-hex" })).toBeNull();
    expect(exportFileDigest({})).toBeNull();
  });
});

describe("exportedFileFields (#3581)", () => {
  const baseFile = (over: Partial<ScriptExportedFile>): ScriptExportedFile => ({
    label: "Schedule CSV",
    target: "csv",
    fileName: "schedule.csv",
    mime: "text/csv",
    sizeBytes: 42,
    sha256: "e".repeat(64),
    revision: 5,
    scope: { kind: "model" },
    ...over,
  });

  it("emits both `digest` (sha384) and legacy `sha256` for dual-written records", () => {
    const digest = `sha384:${"1".repeat(96)}`;
    const fields = exportedFileFields([baseFile({ digest })]);
    expect(fields).toEqual({
      exported_files: [
        expect.objectContaining({
          index: 1,
          file_name: "schedule.csv",
          digest,
          sha256: "e".repeat(64),
        }),
      ],
    });
  });

  it("preserves compatibility for legacy sha256-only ScriptExportedFile records", () => {
    const fields = exportedFileFields([baseFile({})]);
    expect(fields).toEqual({
      exported_files: [
        expect.objectContaining({
          index: 1,
          digest: `sha256:${"e".repeat(64)}`,
          sha256: "e".repeat(64),
        }),
      ],
    });
  });

  it("omits `digest` rather than emitting corrupt data when a mock has a non-hex sha256 and no digest", () => {
    const fields = exportedFileFields([baseFile({ sha256: "synthetic-placeholder" })]);
    const [row] = (fields.exported_files as Record<string, unknown>[]);
    expect(row).not.toHaveProperty("digest");
    expect(row?.sha256).toBe("synthetic-placeholder");
  });
});

describe("exportScriptRequests & localScriptFileExporter dual-write (#3581)", () => {
  const objRequest: ScriptExportRequest = {
    target: "obj",
    scope: { kind: "model" },
    label: "Test OBJ",
    fileName: "test.obj",
  };

  it("dual-writes matching sha384 `digest` and legacy `sha256` to both persist and ScriptExportedFile", async () => {
    const persisted: ExportArtifactToPersist[] = [];
    const files = await exportScriptRequests(fixtureModel(), [objRequest], {
      async persist(artifact) {
        persisted.push(artifact);
        return { downloadUrl: "https://example.test/files/1" };
      },
    });
    expect(files).toHaveLength(1);
    expect(persisted).toHaveLength(1);
    const bytes = persisted[0]!.bytes;
    const expectedDigest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
    const expectedSha256 = createHash("sha256").update(bytes).digest("hex");

    expect(persisted[0]!.digest).toBe(expectedDigest);
    expect(persisted[0]!.sha256).toBe(expectedSha256);
    expect(persisted[0]!.artifact.row.digest).toBe(expectedDigest);
    expect(files[0]!.digest).toBe(expectedDigest);
    expect(files[0]!.sha256).toBe(expectedSha256);
    expect(CONTENT_DIGEST_RE.test(files[0]!.digest!)).toBe(true);
    expect(exportFileDigest(files[0]!)).toBe(expectedDigest);
  });

  it("writes sha384 `digest` on saved PNG exports too", async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const persisted: ExportArtifactToPersist[] = [];
    const files = await exportScriptRequests(
      fixtureModel(),
      [{ target: "png", scope: { kind: "sheet", sheetId: "sh-1" }, label: "Sheet PNG", fileName: "a101.png" }],
      {
        imageRenderer: async () => [{
          label: "Sheet PNG", kind: "sheet", targetId: "sh-1", targetName: "A-101", revision: 5,
          widthPx: 100, heightPx: 80, dpi: 150, regionMm: { min: { x: 0, y: 0 }, max: { x: 100, y: 80 } }, png: pngBytes,
        }],
        async persist(artifact) {
          persisted.push(artifact);
          return { downloadUrl: "https://example.test/files/png" };
        },
      },
    );
    const expectedDigest = `sha384:${createHash("sha384").update(pngBytes).digest("hex")}`;
    const expectedSha256 = createHash("sha256").update(pngBytes).digest("hex");
    expect(persisted[0]!.artifact.row.digest).toBe(expectedDigest);
    expect(persisted[0]!.digest).toBe(expectedDigest);
    expect(files[0]!.digest).toBe(expectedDigest);
    expect(files[0]!.sha256).toBe(expectedSha256);
  });

  it("names new local export files using the sha384 digest prefix while preserving both digest and sha256", async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), "mutinybim-sha384-local-"));
    const fixedClock = () => new Date("2026-12-30T12:00:00.000Z");
    try {
      const exported = await localScriptFileExporter(outDir, fixedClock)(
        null,
        { project_id: "local", model_id: "export-digest-test" },
        fixtureModel(),
        [objRequest],
      );
      expect(exported).toHaveLength(1);
      const file = exported[0]!;
      expect(file.filePath).toBeTruthy();
      const onDisk = new Uint8Array(await readFile(file.filePath!));
      const expectedSha384Hex = createHash("sha384").update(onDisk).digest("hex");
      const expectedSha256Hex = createHash("sha256").update(onDisk).digest("hex");
      expect(file.digest).toBe(`sha384:${expectedSha384Hex}`);
      expect(file.sha256).toBe(expectedSha256Hex);
      expect(path.basename(file.filePath!)).toBe(`2026-12-30T12-00-00-000Z-${expectedSha384Hex.slice(0, 8)}-test.obj`);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
