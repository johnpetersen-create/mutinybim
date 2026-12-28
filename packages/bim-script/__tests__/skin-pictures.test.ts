/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { landImport, meshFileOf, meshFilePartModel, meshFileRecord, writeSkinFile, type BimElement, type Command } from "@permitzip/bim-kernel";
import { defineScript, ifc, parts, units } from "../src";
import { commandsOf, EMPTY } from "./support/record-part";

/** The first bytes of a PNG: enough to say it is one, and how large. */
const png = (side: number, seed: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, side >> 8, side & 255, 0, 0, side >> 8, side & 255, seed]);
const triangle = { positions: Float32Array.from([0, 0, 0, 900, 0, 0, 0, 0, 900]), normals: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0]), uvs: new Float32Array(6), boneIndex: new Uint16Array(12), boneWeight: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]) };

it("draws a character's pictures as large as a part can hold, giving up what shines and the bumps before the colors", async () => {
  const names = ["Head", "Body", "Cloth"];
  const file = writeSkinFile({
    ...triangle, bones: [{ name: "Root", parent: -1, at: [0, 0, 0] }], indices: Uint32Array.from([0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2]), moves: [], notes: [],
    pieces: [0, 1, 2, 3].map((material) => ({ material, from: material * 3, count: 3 })),
    materials: [...names.map((name, i) => ({ name, color: "#ffffff", metalness: 0, roughness: 1, bothSides: false, picture: i * 3, normal: i * 3 + 1, shine: i * 3 + 2 })), { name: "Hair", color: "#ffffff", metalness: 0, roughness: 0.5, bothSides: true, picture: 9, cutout: 0.35 }],
    pictures: Array.from({ length: 10 }, (_, i) => ({ type: "image/png" as const, bytes: png(i === 9 ? 1024 : 2048, i) })),
  }, { title: "Person", author: "The tests", license: "CC0-1.0" });
  if (typeof file === "string") throw new Error(file);
  const example = defineScript({
    kind: "layout", reads: { kinds: ["mesh_file"] }, parameters: {},
    run(ctx) {
      for (const found of parts.skinFiles(ctx)) ctx.edit({ type: "save_part_types", types: [{ typeId: "person", definition: parts.part("Person", { type: "File", category: "generic" }).skinFigure(found).build() }] });
    },
  });
  const [save] = (await commandsOf(example, landImport(EMPTY, [meshFileRecord(file.info)]).model)).filter((c): c is Extract<Command, { type: "save_part_types" }> => c.type === "save_part_types");
  const sizes = save?.types[0]?.definition.materials?.map((m) => [m.name, ...(["color", "normal", "shine"] as const).map((layer) => m.textures?.paint?.[layer]?.width)]);
  expect(sizes).toEqual([["Head", 2048, 1024, 1024], ["Body", 2048, 1024, 1024], ["Cloth", 1024, 1024, 1024], ["Hair", 1024, undefined, undefined]]);
});

it("reads a stored file it doesn't know the format of, and a part's detailed look, as neither a character nor a solid", async () => {
  const { info } = meshFileOf({ positions: Float64Array.from([0, 0, 0, 900, 0, 0, 0, 900, 0, 0, 0, 900]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
  const digest = `sha384:${"b".repeat(96)}`, look = meshFileRecord({ digest, format: "glb", bytes: 900, triangles: 12 });
  const unknown = { ...meshFileRecord(info), mesh: { ...info, format: "mbcloth" } } as unknown as BimElement;
  const stone = { id: "stone", kind: "part_type", version: 1, authoredRev: {}, definition: { ...parts.part("Stone", { type: "File", category: "generic" }).box({ length: units.mm(100), width: units.mm(100), height: units.mm(100) }).build(), model: meshFilePartModel(info) } } as unknown as BimElement;
  const type = { id: "lamp", kind: "part_type", version: 1, authoredRev: {}, definition: { ...parts.part("Lamp", { type: "File", category: "generic", visualAsset: { format: "glb", uri: "/lamp.glb", digest } }).box({ length: units.mm(100), width: units.mm(100), height: units.mm(100) }).build() } } as unknown as BimElement;
  const readIn = async (elements: readonly BimElement[]) => {
    let read: unknown;
    await commandsOf(defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) { read = [parts.skinFiles(ctx), ifc.mesh(ctx, "lamp"), ifc.mesh(ctx, "stone")]; ctx.report("Read", {}); },
    }), { ...EMPTY, elements: Object.fromEntries(elements.map((el) => [el.id, el])) });
    return read;
  };
  expect(await readIn([unknown, look, type, stone])).toEqual([[], null, null]);
  // The same file in the format it is in is read.
  expect(await readIn([meshFileRecord(info), look, type, stone])).toEqual([[], null, expect.objectContaining({ digest: info.digest })]);
});
