/**
 * @jest-environment node
 *
 * Paintings: what is drawn on a surface, kept in the record that wears it. A
 * project material may be painted, a part type may bring painted materials of
 * its own, and a picture file is named by id and digest, never by address.
 */
import {
  MATERIALS_PAINT_FEATURE, PAINT_LIMITS, PART_MATERIAL_LIMITS, PARTS_MATERIALS_FEATURE, checkPicture, contentKey, exampleFoldingLeaves, materialIn,
  materialPaintSchema, paintPart, paintPictures, paintingCost, paintingSchema, partMaterial, partMaterialSchema, partOwnMaterial, partTypeDefinitionSchema, partTypeIssues,
  partTypeProtocolFeatures, isLibraryPicture, libraryMaterialBody, libraryPicture, libraryRowWithoutPictures, partPictures, partWithoutPictures, projectMaterials, readPictureFile, PICTURE_LIMITS,
  type Painting, type PartMaterial, type PartTypeDefinition,
} from "../src";
import { sha384Digest } from "../src/authorship/sha384";
import { twoLevels } from "./a13a-fixtures";

const star: Painting = { width: 64, height: 32, marks: [{ kind: "path", points: [32, 2, 40, 28, 8, 12, 56, 12, 24, 28], closed: true, fill: "#ffcc00" }] };
const seat: PartMaterial = { id: "part.seat", name: "Seat", color: "#224488", textures: { paint: { color: star }, fit: "once", faces: ["top"] } };
const NO_DIGEST = `sha384:${"0".repeat(96)}`;

/** The first bytes of a picture: enough for its type and size. */
function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(32);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}
function webp(kind: "VP8X" | "VP8L" | "VP8 ", body: readonly number[]): Uint8Array {
  const b = new Uint8Array(40);
  const word = (at: number, s: string) => b.set([...s].map((c) => c.charCodeAt(0)), at);
  word(0, "RIFF");
  word(8, "WEBP");
  word(12, kind);
  b.set(body, 20);
  return b;
}

const leaves = exampleFoldingLeaves();

describe("a painting", () => {
  it("is refused past any of its limits, in words, and counts what repeats draw", () => {
    expect(paintingSchema.safeParse(star).success).toBe(true);
    const problem = (painting: unknown) => paintingSchema.safeParse(painting).error?.issues[0]?.message;
    const dot = { kind: "ellipse", x: 1, y: 1, rx: 1, ry: 1, fill: "#000000" } as const;
    const weave = { kind: "repeat", dx: 2, dy: 2, columns: 1000, rows: 101, marks: [dot] } as const;
    expect(paintingCost({ ...star, marks: [{ ...weave, marks: [dot] }] })).toMatchObject({ marks: 2, drawn: 101_000 });
    expect(problem({ ...star, marks: [weave] })).toMatch(/101000 things to draw.*most is 100000/);
    const stroke = { kind: "path", points: Array.from({ length: 20_000 }, () => 1), stroke: "#000000" } as const;
    expect(problem({ ...star, marks: [stroke, stroke] })).toMatch(/40000 coordinates.*most is 30000/);
    const picture = { kind: "picture", picture: { fileId: "f", contentHash: NO_DIGEST }, x: 0, y: 0, width: 9, height: 9 } as const;
    expect(problem({ ...star, marks: Array.from({ length: PAINT_LIMITS.pictures + 1 }, () => picture) })).toMatch(/9 pictures.*most is 8/);
    expect(paintingSchema.safeParse({ ...star, width: PAINT_LIMITS.maxSide + 1 }).success).toBe(false);
  });

  it("is refused when its marks fill the sheet too many times over, wherever the filling hides", () => {
    const sheet = { width: 1024, height: 1024 };
    const problem = (marks: readonly unknown[]) => paintingSchema.safeParse({ ...sheet, marks }).error?.issues[0]?.message;
    const all = { kind: "rect", x: 0, y: 0, width: 1024, height: 1024, fill: "#ff0000" } as const;
    const over = /sheets' worth of marks, repeats counted; the most is 100/;
    expect(problem(Array.from({ length: PAINT_LIMITS.covered }, () => all))).toBeUndefined();
    expect(problem([{ kind: "repeat", dx: 0, dy: 0, columns: 1000, rows: 100, marks: [all] }])).toMatch(over);
    expect(problem([{ kind: "ring", x: 0, y: 0, count: 200, marks: [{ kind: "ellipse", x: 512, y: 512, rx: 600, ry: 600 }] }])).toMatch(over);
    expect(problem([{ kind: "speckle", x: 0, y: 0, width: 9, height: 9, count: 20_000, seed: 1, minSize: 1, maxSize: 900, colors: ["#000000"] }])).toMatch(over);
    expect(problem([{ kind: "path", points: Array.from({ length: 2000 }, (_, i) => (i % 4 < 2 ? 0 : 1024)), stroke: "#000000", strokeWidth: 200 }])).toMatch(over);
    // A mark reaching far past the sheet costs one sheet, not its own size.
    expect(paintingCost({ ...sheet, marks: [{ ...all, x: -4000, y: -4000, width: 8000, height: 8000 }] }).filled).toBeLessThan(1024 * 1024 * 1.05);
    // A cloth woven thread by thread over the whole sheet, and an afternoon of thick brush strokes.
    const cell = [0, 1, 2, 3, 4].map((i) => ({ kind: "rect", x: i * 2, y: 0, width: 8, height: 8, fill: "#202020", stroke: "#404040", strokeWidth: 1 }));
    expect(problem([all, { kind: "repeat", dx: 8, dy: 8, columns: 128, rows: 128, marks: cell }])).toBeUndefined();
    expect(problem(Array.from({ length: 400 }, () => ({ kind: "path", points: [0, 0, 700, 700, 100, 900, 900, 100], smooth: true, stroke: "#ff0000", strokeWidth: 48 })))).toBeUndefined();
  });

  it("takes no address, no script and no unknown mark", () => {
    const old = `sha256:${"0".repeat(64)}`;
    const bad = [
      { kind: "picture", picture: { fileId: "f", contentHash: old }, x: 0, y: 0, width: 9, height: 9 },
      { kind: "picture", picture: { fileId: "f", contentHash: "https://example.com/a.png" }, x: 0, y: 0, width: 9, height: 9 },
      { kind: "picture", picture: { fileId: "f", contentHash: NO_DIGEST, uri: "https://example.com" }, x: 0, y: 0, width: 9, height: 9 },
      { kind: "rect", x: 0, y: 0, width: 9, height: 9, fill: "url(#a)" },
      { kind: "svg", markup: "<svg/>" },
    ];
    for (const mark of bad) expect(paintingSchema.safeParse({ ...star, marks: [mark] }).success).toBe(false);
  });

  it("is known by its content, whichever object holds it", () => {
    expect(contentKey(structuredClone(star))).toBe(contentKey(star));
    expect(contentKey({ ...star, width: 65 })).not.toBe(contentKey(star));
  });
});

describe("a picture file", () => {
  it("is told by its bytes: PNG, JPEG or WebP, within the limits", () => {
    expect(readPictureFile(png(300, 200))).toEqual({ mime: "image/png", widthPx: 300, heightPx: 200 });
    const size = { mime: "image/webp", widthPx: 300, heightPx: 200 };
    expect(readPictureFile(webp("VP8X", [0, 0, 0, 0, 0x2b, 1, 0, 0xc7, 0, 0]))).toEqual(size);
    expect(readPictureFile(webp("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x2c, 1, 0xc8, 0]))).toEqual(size);
    // 14 bits of width less 1, then 14 of height less 1.
    const bits = 299 | (199 << 14);
    expect(readPictureFile(webp("VP8L", [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >> 24) & 255]))).toEqual(size);
    expect(readPictureFile(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toEqual({ problem: "This isn't a PNG, JPEG or WebP picture." });
    expect(readPictureFile(png(60_000, 60_000))).toMatchObject({ problem: expect.stringMatching(/most is 4096 on a side/) });
    const heavy = new Uint8Array(PICTURE_LIMITS.bytes + 1);
    heavy.set(png(8, 8));
    expect(readPictureFile(heavy)).toMatchObject({ problem: expect.stringMatching(/most is 8 MB/) });
  });

  it("is drawn only when it is the one that was put there", async () => {
    const bytes = png(10, 10);
    const ref = { fileId: "f", contentHash: sha384Digest(bytes) };
    await expect(checkPicture(ref, bytes)).resolves.toMatchObject({ mime: "image/png" });
    await expect(checkPicture(ref, png(10, 11))).resolves.toMatchObject({ problem: expect.stringMatching(/digest differs/) });
  });
});

describe("a painted project material", () => {
  const entry = { type: "material", id: "project.flag", name: "Flag", color: "#ffffff", textures: { paint: { color: star }, tileWidthMm: 300 } } as const;

  it("is saved and read back like any other", () => {
    const m = twoLevels("painted-material");
    m.ok({ type: "save_catalog_entry", entry });
    expect(materialIn(m.head.elements, "project.flag")?.textures).toEqual(entry.textures);
    expect(projectMaterials(m.head)).toHaveLength(1);
  });

  it("is refused in words where the model server would drop the paint", () => {
    const m = twoLevels("painted-material-old");
    const old = (feature: string) => feature !== MATERIALS_PAINT_FEATURE;
    expect(m.refused({ type: "save_catalog_entry", entry }, old)).toMatch(/can't be painted yet.*older version/);
    m.ok({ type: "save_catalog_entry", entry: { ...entry, textures: { tileWidthMm: 300 } } }, old);
  });

  it("travels to a library with what was drawn, and leaves the project's picture files behind", () => {
    const m = twoLevels("painted-material-library");
    const picture = { kind: "picture", picture: { fileId: "private-file", contentHash: NO_DIGEST }, x: 0, y: 0, width: 9, height: 9 } as const;
    m.ok({ type: "save_catalog_entry", entry: { ...entry, textures: { ...entry.textures, paint: { color: { ...star, marks: [picture, ...star.marks] } } } } });
    const def = materialIn(m.head.elements, "project.flag");
    if (!def) throw new Error("the material wasn't saved");
    const body = JSON.stringify(libraryMaterialBody(def, { scope: "personal" }));
    expect(body).not.toContain("private-file");
    expect(body).toContain('"path"');

    // The same rule for a row somebody else wrote, wherever it keeps its textures, and for a paint nobody can read.
    const textures = { tileWidthMm: 300, paint: { color: { ...star, marks: [picture, ...star.marks] } }, fit: "once" };
    const row = libraryRowWithoutPictures({ id: "a", textures, metadata: { textures, other: 1 } });
    expect(row).toEqual({ id: "a", textures: { ...textures, paint: { color: star } }, metadata: { textures: { ...textures, paint: { color: star } }, other: 1 } });
    expect(libraryRowWithoutPictures({ textures: { ...textures, paint: { color: { ...star, marks: [picture] } } } })).toEqual({ textures: { tileWidthMm: 300 } });
    expect(libraryRowWithoutPictures({ textures: { ...textures, paint: { newer: picture } } })).toEqual({ textures: { tileWidthMm: 300 } });
  });
});

describe("a part type painted with pictures", () => {
  const digest = (of: string) => `sha384:${of.repeat(96)}`;
  const picture = (fileId: string, of: string) => ({ kind: "picture" as const, picture: { fileId, contentHash: digest(of) }, x: 0, y: 0, width: 9, height: 9 });
  const part = { materials: [{ id: "part.badge", name: "Badge", color: "#ffffff", textures: { paint: { color: { width: 64, height: 64, marks: [picture("private-a", "a"), { kind: "repeat" as const, marks: [picture("private-b", "b")], dx: 9, dy: 9, columns: 2, rows: 2 }] } } } }] };

  it("names only the library's own copies in a library, and says how many stayed behind", () => {
    const all = partWithoutPictures(part, ({ contentHash }) => contentHash);
    expect(all.pictures).toBe(0);
    expect(JSON.stringify(all.definition)).not.toContain("private");
    expect(partPictures(all.definition)).toEqual([libraryPicture(digest("a")), libraryPicture(digest("b"))]);
    expect(partPictures(all.definition).every(({ fileId }) => isLibraryPicture(fileId))).toBe(true);
    // Once more, as when somebody else saves it again: nothing changes.
    expect(partWithoutPictures(all.definition, ({ contentHash }) => contentHash).definition).toEqual(all.definition);

    const one = partWithoutPictures(part, ({ contentHash }) => (contentHash === digest("a") ? contentHash : null));
    expect(one.pictures).toBe(1);
    expect(partPictures(one.definition)).toEqual([libraryPicture(digest("a"))]);
    expect(partWithoutPictures(part)).toMatchObject({ pictures: 2, definition: { materials: [{ textures: {} }] } });
  });
});

describe("a part type's own material", () => {
  const painted = (): PartTypeDefinition => {
    const out = paintPart(leaves, seat);
    if (!out) throw new Error("nothing was painted");
    return partTypeDefinitionSchema.parse(out);
  };

  it("goes in the type, and is found by the bodies that name it and nobody else", () => {
    const def = painted();
    expect(partTypeIssues(def)).toEqual([]);
    expect(partTypeProtocolFeatures(def)).toContain(PARTS_MATERIALS_FEATURE);
    expect(partTypeProtocolFeatures(leaves)).not.toContain(PARTS_MATERIALS_FEATURE);
    const found = partOwnMaterial(def, "part.seat");
    expect(found).toMatchObject({ name: "Seat", color: "#224488" });
    expect(partMaterial(leaves, "part.seat")).toBeNull();
    // Two types may each have a seat. Only equal ones share an id, so a renderer never mixes them up.
    const other = partOwnMaterial({ materials: [{ ...seat, color: "#aa0000" }] }, "part.seat");
    expect(other?.id).not.toBe(found?.id);
    expect(partOwnMaterial({ materials: [structuredClone(seat)] }, "part.seat")?.id).toBe(found?.id);
  });

  it("is refused when a body names one the type doesn't have, or two share an id", () => {
    const { materials: _gone, ...bare } = painted();
    expect(partTypeIssues(bare)[0]?.message).toMatch(/names part\.seat, which isn't one of the part's own materials/);
    expect(partTypeDefinitionSchema.safeParse({ ...painted(), materials: [seat, seat] }).error?.issues[0]?.message).toMatch(/two materials called part\.seat/);
  });

  it("bounds what all its paintings together ask of a graphics card", () => {
    const big: Painting = { ...star, width: 2048, height: 2048 };
    /** One dot apart, so no two are the same painting. */
    const own = (painting: Painting, i: number): Painting => ({ ...painting, marks: [...painting.marks, { kind: "rect", x: i, y: 0, width: 1, height: 1, fill: "#000000" }] });
    const materials = Array.from({ length: 5 }, (_, i): PartMaterial => ({ ...seat, id: `part.m${i}`, textures: { paint: { color: own(big, i) } } }));
    const read = partTypeDefinitionSchema.safeParse({ ...leaves, materials });
    expect(read.error?.issues[0]?.message).toContain(`the most is ${PART_MATERIAL_LIMITS.pixels}`);
    // The same painting on all of them is drawn once.
    expect(partTypeDefinitionSchema.safeParse({ ...leaves, materials: materials.map((m) => ({ ...m, textures: { paint: { color: big } } })) }).success).toBe(true);

    // Each of these paintings is fine by itself. Together they would keep whoever opens the model waiting.
    const together = (color: Painting) => partTypeDefinitionSchema.safeParse({ ...leaves, materials: Array.from({ length: PART_MATERIAL_LIMITS.materials }, (_, i): PartMaterial => ({ ...seat, id: `part.m${i}`, textures: { paint: { color: own(color, i) } } })) }).error?.issues[0]?.message;
    const dots: Painting = { width: 8, height: 8, marks: [{ kind: "speckle", x: 0, y: 0, width: 8, height: 8, count: 5000, seed: 1, minSize: 0.1, maxSize: 0.1, colors: ["#000000"] }] };
    for (let i = 0; i < 3; i++) dots.marks.push(dots.marks[0]!);
    expect(paintingSchema.safeParse({ ...dots, width: 128, height: 128 }).success).toBe(true);
    expect(together({ ...dots, width: 128, height: 128 })).toContain(`things to draw together; the most is ${PART_MATERIAL_LIMITS.drawn}`);
    const layers: Painting = { width: 600, height: 600, marks: Array.from({ length: 90 }, () => ({ kind: "rect" as const, x: 0, y: 0, width: 600, height: 600, fill: "#000000" })) };
    expect(together(layers)).toContain(`together; the most is ${PART_MATERIAL_LIMITS.filled}`);
  });

  it("paints some bodies, replaces one finish, and drops one nothing names any more", () => {
    const { model } = leaves;
    if (!model || !("bodies" in model)) throw new Error("the example has no bodies");
    const body = model.bodies.find((b) => b.features.length > 0);
    if (!body) throw new Error("the example has no body with a solid");
    const one = paintPart(leaves, seat, { bodies: [body.id] });
    const wearing = (def: PartTypeDefinition | null) => (def?.model?.features ?? []).filter((f) => "material" in f && f.material === "part.seat").map((f) => f.id);
    expect(wearing(one).length).toBeGreaterThan(0);
    expect(wearing(one).length).toBeLessThan(wearing(painted()).length);
    expect(paintPart(leaves, seat, { bodies: ["nothing"] })).toBeNull();
    const again = one && paintPart(one, { id: "part.new", name: "New", color: "#000000" }, { replaces: "part.seat" });
    expect(again?.materials?.map((m) => m.id)).toEqual(["part.new"]);
  });

  it("is refused in words where the model server would drop it, and saved where it wouldn't", () => {
    const m = twoLevels("own-material");
    const command = { type: "save_part_types", types: [{ typeId: "seat", definition: painted() }] };
    expect(m.refused(command, (feature) => feature !== PARTS_MATERIALS_FEATURE)).toMatch(/materials of their own/);
    m.ok(command);
    expect(m.head.elements.seat).toMatchObject({ definition: { materials: [{ id: "part.seat" }] } });
  });

  it("holds pictures by id and digest only", () => {
    expect(partMaterialSchema.safeParse({ ...seat, textures: { albedo: "https://example.com/a.png" } }).success).toBe(false);
    expect(partMaterialSchema.safeParse({ ...seat, textures: { paint: { color: star }, faces: ["top"] } }).error?.issues[0]?.message).toMatch(/fit "once"/);
    expect(paintPictures(materialPaintSchema.parse({ color: star }))).toEqual([]);
  });
});
