/**
 * @jest-environment node
 *
 * #3581 Step 1: ExportArtifactRow.digest writes sha384:<hex> synchronously
 * across all export targets, matching Node's SHA-384 for both small payloads
 * and large binary buffers (>= 64 KiB native fast path, including subarrays).
 */
import { createHash } from "node:crypto";
import { CONTENT_DIGEST_RE, DEFAULT_SETTINGS, asRevision, executeCommand, sha384, sha384Digest, toHex, withUpgradePolicy, type Command, type ModelState } from "../src";
import { describeExport, exportTo } from "../src/formats";

function wallModel(): ModelState {
  let model: ModelState = { modelId: "digest-check", revision: asRevision(3), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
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
  ];
  for (const cmd of cmds) {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  }
  return model;
}

describe("export artifact sha384 digest (#3581)", () => {
  it("writes a sha384:<96 hex> digest in describeExport matching the bytes", () => {
    const bytes = new TextEncoder().encode("deterministic-export-payload\n");
    const expected = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
    const artifact = describeExport(
      { id: "csv", label: "CSV", mediaType: "text/csv" },
      { model: wallModel(), project: { id: "p1", name: "Digest test" }, timeStamp: "2026-12-30T00:00:00Z", scope: { kind: "model" } },
      { bytes, fileName: "schedule.csv", summary: "1 row", warnings: [] },
    );
    expect(artifact.row.digest).toBe(expected);
    expect(artifact.row.digest).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(CONTENT_DIGEST_RE.test(artifact.row.digest)).toBe(true);
  });

  it("uses sha384Digest for built-in export targets via exportTo", () => {
    const model = wallModel();
    const out = exportTo("obj", {
      model,
      project: { id: "p1", name: "Digest test" },
      timeStamp: "2026-12-30T00:00:00Z",
      scope: { kind: "model" },
    });
    const expected = `sha384:${createHash("sha384").update(out.bytes).digest("hex")}`;
    expect(out.row.digest).toBe(expected);
    expect(out.row.digest).toMatch(/^sha384:[0-9a-f]{96}$/);
  });

  it("matches pure-JS sha384 and Node SHA-384 across the 64 KiB native threshold and non-zero byteOffset subarrays", () => {
    const backing = new Uint8Array(70_000);
    for (let i = 0; i < backing.length; i++) backing[i] = (i * 31 + 17) & 0xff;
    // Slice at a non-zero offset spanning >= 65536 bytes to verify subarray bounds are respected.
    const view = backing.subarray(123, 123 + 66_000);
    const native = `sha384:${createHash("sha384").update(view).digest("hex")}`;
    const portable = `sha384:${toHex(sha384(view))}`;
    expect(sha384Digest(view)).toBe(native);
    expect(sha384Digest(view)).toBe(portable);
    // Small subarray below threshold also matches.
    const small = backing.subarray(19, 19 + 512);
    expect(sha384Digest(small)).toBe(`sha384:${createHash("sha384").update(small).digest("hex")}`);
  });
});
