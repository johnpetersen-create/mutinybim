// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, rendering, runScript, sliceModel, units, type AssetIntakeRecord, type AssetIntakeResult } from "../src";
import example from "../examples/asset-intake";

installFirstPartyAddOns();
const apply = (model: ModelState, commands: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
  const r = executeCommand(m, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}, model));
const EMPTY = apply({ modelId: "intake", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
const A = "intake:basin-a@1", B = "intake:basin-b@1", DIGEST = `sha384:${"a".repeat(96)}`;
let model: ModelState, said: { label: string; value: unknown }[];
beforeAll(async () => {
  const out = await withUpgradePolicy(() => true, () => runScript(example, { slice: sliceModel(EMPTY, example.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "intake" }));
  said = (out.report ?? []).map((r) => ({ label: r.label, value: r.value }));
  if (out.kind !== "edits") throw new Error("no edits");
  model = apply(EMPTY, out.batches.flatMap((b) => ("commands" in b ? (b.commands as Command[]) : [b as unknown as Command])));
});
const rights = { license: "Permission", holder: "Maker", evidence: "Letter" };
const size = { width: units.mm(500), depth: units.mm(400), height: units.mm(150), basis: "verified" as const, source: "Sheet" };
const rec = (over: Partial<AssetIntakeRecord> = {}): AssetIntakeRecord => ({ maker: "Maker", sku: "X-1", revision: "1", source: "List", rights, size, ...over });
async function review(records: readonly AssetIntakeRecord[], on: ModelState = model): Promise<readonly AssetIntakeResult[]> {
  let got: readonly AssetIntakeResult[] = [];
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { got = rendering.reviewAssetIntake(ctx, { records }).records; ctx.report("done", true); } });
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(on, script.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "intake" }));
  expect(out.kind === "edits" ? out.batches : []).toEqual([]);
  return got;
}
const problems = (r: AssetIntakeResult | undefined) => r?.notes.map((n) => n.problem);

describe("rendering.reviewAssetIntake", () => {
  it("runs its example: one clear, a pair held, one without rights held, and a replacement to review", () => {
    expect((said[0]?.value as { sku: string; status: string; placed: number }[]).map((r) => [r.sku, r.status, r.placed])).toEqual([["SB-100", "clear", 2], ["SB-200", "hold", 0], ["sb 200", "hold", 0], ["SB-300", "hold", 0], ["SB-400", "review", 0]]);
  });
  it("matches a SKU through capitals, spaces and dashes, and keeps makers apart", async () => {
    const got = await review([rec({ sku: "AB-12" }), rec({ sku: "ab 12", revision: "2" }), rec({ maker: "Other", sku: "AB-12" })]);
    expect(got.map(problems)).toEqual([["duplicate_sku"], ["duplicate_sku"], []]);
    expect(got[0]?.notes[0]?.detail).toContain("revisions 1 and 2");
    expect((await review([rec({ sku: "A_B.1/2" }), rec({ sku: "ab12" })])).map(problems)).toEqual([["duplicate_sku"], ["duplicate_sku"]]);
  });
  it("never takes a size or a rating without its source as verified", async () => {
    const [none, loose] = await review([rec({ sku: "a", size: undefined as never }), rec({ sku: "b", size: { ...size, basis: "illustrative" }, ratings: [{ name: "Load", value: "5 kN", basis: "illustrative" }] })]);
    expect([problems(none), none?.status]).toEqual([["size_unverified"], "review"]);
    expect(problems(loose)).toEqual(["size_unverified", "rating_unverified"]);
    await expect(review([rec({ size: { ...size, source: "" } })])).rejects.toThrow("needs its source");
    await expect(review([rec({ ratings: [{ name: "Load", value: "5 kN", basis: "verified" }] })])).rejects.toThrow("a verified one its source");
  });
  it("tells the picture that was looked at from another, from none and from one with no fingerprint", async () => {
    const dress = (visualAsset: object): ModelState => {
      const el = model.elements[A];
      if (el?.kind !== "part_type") throw new Error("type");
      return apply(model, [{ type: "save_part_types", types: [{ typeId: A, definition: { ...el.definition, visualAsset } }] } as Command]);
    };
    const picture = { digest: DIGEST }, glb = { format: "glb", uri: "/a.glb" };
    const ask = async (on: ModelState, over: Partial<AssetIntakeRecord> = { picture }) => { const [r] = await review([rec({ partType: A, ...over })], on); return [r?.status, ...(problems(r) ?? [])]; };
    expect(await ask(dress({ ...glb, digest: DIGEST }))).toEqual(["clear"]);
    expect(await ask(dress({ ...glb, digest: `sha384:${"b".repeat(96)}` }))).toEqual(["hold", "picture_changed"]);
    expect(await ask(model)).toEqual(["hold", "picture_missing"]);
    expect(await ask(dress(glb))).toEqual(["review", "picture_not_fingerprinted"]);
    expect(await ask(dress({ ...glb, digest: DIGEST }), {})).toEqual(["review", "picture_not_fingerprinted"]);
  });
  it("counts the placed parts a replacement would change, and the ports they would lose", async () => {
    const [swap, back] = await review([rec({ sku: "b", partType: B, replaces: A }), rec({ sku: "a", partType: A, replaces: B })]);
    expect(swap).toMatchObject({ status: "review", placed: [], replacement: { from: A, placed: ["intake-basin-1", "intake-basin-2"], connected: [], portsLost: ["hot"], portsAdded: [] } });
    expect(problems(swap)).toEqual(["replaces_placed", "ports_differ"]);
    expect(back).toMatchObject({ status: "clear", placed: ["intake-basin-1", "intake-basin-2"], replacement: { placed: [], portsLost: [], portsAdded: ["hot"] } });
  });
  it("holds incomplete replacements and excludes deleted parts", async () => {
    const on = apply(model, [{ type: "delete_elements", ids: ["intake-basin-1"], policy: "disconnect" }]);
    const [missing, unspecified, replacement] = await review([
      rec({ sku: "none", partType: A, replaces: "gone" }), rec({ sku: "no-new", replaces: A }), rec({ sku: "new", partType: B, replaces: A }),
    ], on);
    for (const r of [missing, unspecified]) expect(r).toMatchObject({ status: "hold", notes: [{ problem: "part_type_missing" }], replacement: null });
    expect(missing?.placed).toEqual(["intake-basin-2"]);
    expect(replacement?.replacement?.placed).toEqual(["intake-basin-2"]);
  });

  it("checks the actual port size when two types use the same parameter name", async () => {
    const original = model.elements[A];
    if (original?.kind !== "part_type") throw new Error("type");
    const save = (typeId: string, bore: number) => ({ typeId, definition: {
      ...original.definition, typeName: typeId, typeParams: [{ name: "bore", label: "Bore", kind: "number" as const }], typeValues: { bore },
      connectors: original.definition.connectors.map((c) => c.id === "cold" ? { ...c, diameter: { param: "bore" } } : c),
    } });
    const run = async (bore: number) => {
      const on = apply(model, [{ type: "save_part_types", types: [save(A, 12.7), save(B, bore)] }]);
      return (await review([rec({ partType: A, replaces: B })], on))[0];
    };
    expect(await run(12.7)).toMatchObject({ status: "clear", replacement: { portsLost: [], portsAdded: [] } });
    expect(await run(25.4)).toMatchObject({ status: "review", replacement: { portsLost: ["cold"], portsAdded: ["cold"] } });
  });

  it("names an unknown intake option before looking for records", async () => {
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        // Simulate an untyped script with a misspelled top-level option.
        rendering.reviewAssetIntake(ctx, { recrods: [rec()] } as never);
      },
    });
    await expect(runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "intake-options",
    })).rejects.toThrow("recrods");
  });

  it("refuses unknown options in product evidence even when required fields are supplied", async () => {
    const rating = { name: "Test", value: "1", basis: "verified" as const, source: "Sheet" };
    const inputs = [
      { rights: { ...rights, permision: "unknown" } },
      { picture: { digest: "sha256:" + "a".repeat(64), permision: "unknown" } },
      { size: { ...size, permision: "unknown" } },
      { ratings: [{ ...rating, permision: "unknown" }] },
    ];
    for (const input of inputs) await expect(review([rec(input)])).rejects.toThrow("permision");
  });

  it("gives the record limit for a null spec and rejects null records and ratings in plain words", async () => {
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) { rendering.reviewAssetIntake(ctx, null as never); },
    });
    await expect(runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "intake-null",
    })).rejects.toThrow("give 1 to 500 records");
    await expect(review([null as never])).rejects.toThrow("each record needs");
    await expect(review([rec({ ratings: [null as never] })])).rejects.toThrow("each rating needs");
    await expect(review([rec({ ratings: {} as never })])).rejects.toThrow("ratings must be a list");
  });

  it("refuses a partial view of the placed parts", async () => {
    const script = defineScript({
      kind: "layout", reads: { kinds: ["part_type"] }, parameters: {},
      run(ctx) { rendering.reviewAssetIntake(ctx, { records: [rec({ partType: B, replaces: A })] }); },
    });
    await expect(runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "intake-partial",
    })).rejects.toThrow("needs a complete working model");
  });

  it("holds a part type that isn't here, and refuses a record it can't read", async () => {
    expect((await review([rec({ partType: "no:such@1" })])).map((r) => [r.status, r.partType])).toEqual([["hold", null]]);
    await expect(review([])).rejects.toThrow("1 to 500 records");
    await expect(review([rec({ sku: " " })])).rejects.toThrow("maker, sku, revision and source");
    await expect(review([rec({ picture: { digest: `sha384:${"c".repeat(64)}` } })])).rejects.toThrow("fingerprint");
    await expect(review([rec({ picture: { digest: "abc" } })])).rejects.toThrow("fingerprint");
    await expect(review([rec({ rights: { ...rights, evidence: "" } })])).rejects.toThrow("where that is written down");
  });
});
