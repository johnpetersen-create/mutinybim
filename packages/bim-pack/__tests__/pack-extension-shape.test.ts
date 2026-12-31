/**
 * @jest-environment node
 *
 * The add-on (pack) extension-point surface is committed in
 * golden/extension-points-shape.txt: `PACK_CONTRACT_VERSION` and every
 * registered extension point's id, major version and label from `KNOWN_POINTS`.
 * Adding, renaming, removing or bumping an extension point's version fails here
 * until the file is rewritten (`UPDATE_GOLDEN=1`) in the same change, so a
 * reviewer sees the public contract change in the diff. See
 * docs/COMPATIBILITY.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KNOWN_POINTS, PACK_CONTRACT_VERSION } from "@permitzip/bim-pack";

const GOLDEN = path.join(__dirname, "golden", "extension-points-shape.txt");
const POINT_ID_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** One line per label: whitespace inside it is not part of the shape. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const asciiCompare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function extensionPointsShape(): string {
  const points = [...KNOWN_POINTS]
    .sort((a, b) => asciiCompare(a.id, b.id))
    .map((point) => `${point.id} @ v${point.version} :: ${oneLine(point.label)}`);
  // Keep the inventory mergeable when independent changes add distinct rows.
  // The complete sorted list below already captures additions, version bumps and removals.
  return [
    "# Pack extension points public shape. Written by packages/bim-pack/__tests__/pack-extension-shape.test.ts;",
    "# rewrite with UPDATE_GOLDEN=1 and commit the result. See docs/COMPATIBILITY.md.",
    "",
    `PACK_CONTRACT_VERSION = ${PACK_CONTRACT_VERSION}`,
    "",
    "## Extension points (id @ v<version> :: label)",
    ...points,
    "",
  ].join("\n");
}

describe("pack extension points public shape", () => {
  it("declares a valid semver contract version", () => {
    expect(PACK_CONTRACT_VERSION).toMatch(SEMVER_PATTERN);
  });

  it("registers every extension point once with a valid id, major version and label", () => {
    expect(KNOWN_POINTS.length).toBeGreaterThan(0);
    const ids = KNOWN_POINTS.map((p) => p.id);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    expect(duplicates).toEqual([]);

    for (const point of KNOWN_POINTS) {
      expect(point.id).toMatch(POINT_ID_PATTERN);
      expect(Number.isInteger(point.version)).toBe(true);
      expect(point.version).toBeGreaterThanOrEqual(1);
      expect(oneLine(point.label).length).toBeGreaterThan(0);
    }
  });

  it("matches the committed snapshot (UPDATE_GOLDEN=1 rewrites it)", () => {
    const text = extensionPointsShape();
    if (process.env.UPDATE_GOLDEN === "1") {
      mkdirSync(path.dirname(GOLDEN), { recursive: true });
      writeFileSync(GOLDEN, text);
    }
    // A pack extension point or PACK_CONTRACT_VERSION changed:
    // rerun with UPDATE_GOLDEN=1 and commit golden/extension-points-shape.txt.
    expect(text).toBe(readFileSync(GOLDEN, "utf8").replace(/\r\n/g, "\n"));
  });
});
