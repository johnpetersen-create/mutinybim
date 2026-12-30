/**
 * @jest-environment node
 *
 * Nov 8 showcase. (2) A script placing a built-in part
 * (`builtin:water-closet-floor@1`) was refused "isn't in this model yet; send
 * its definition", and a script has no way to get the definition: the kit
 * now sends the definition from the library's part types (the kernel's and
 * the add-ons' rows). (4) The kit offered `documents.sheetSet`, which the
 * kernel refuses ("Sheet sets aren't built yet"): the kit no longer offers
 * it, and a script that sends the command is told why and saves nothing.
 * The same goes for the planned `insert_library_view`.
 */
import { DEFAULT_SETTINGS, DOCUMENTS_SHEET_SETS_FEATURE, GLOBAL_PARTITION, builtinPartType, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import * as kit from "../src";

const { defineScript, equipment, runScript, sliceModel, units, checkScriptOutput } = kit;
const WC = "builtin:water-closet-floor@1";

function model(withType = false): ModelState {
  const els: BimElement[] = [{ id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement];
  const m: ModelState = { modelId: "showcase", revision: 3 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
  if (!withType) return m;
  const def = builtinPartType(WC)?.definition;
  if (!def) throw new Error("no built-in water closet");
  const type = { id: WC, kind: "part_type", version: 1, authoredRev: {}, partition: GLOBAL_PARTITION, definition: def } as unknown as BimElement;
  return { ...m, elements: { ...m.elements, [WC]: type } };
}

const placeWc = defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part_type"] },
  parameters: {},
  run(ctx) {
    equipment.place(ctx, { level: "L1", type: WC, at: { x: units.ft(4), y: units.ft(8) }, mark: "WC-1" });
    ctx.label("A water closet from the library");
  },
});

async function run(script: kit.ScriptDefinition, m: ModelState) {
  return runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: `sha256:${"2".repeat(64)}` });
}
const steps = (o: kit.ScriptOutput): Command[] => (o.kind === "edits" ? o.batches.flatMap((b) => b.commands as Command[]) : []);

describe("showcase: library parts and sheet sets from a script", () => {
  it("a built-in part places from a script: the kit sends its definition, and the model takes it", async () => {
    const out = await run(placeWc, model());
    const [place] = steps(out);
    expect(place).toMatchObject({ type: "place_part", typeId: WC, partType: builtinPartType(WC)?.definition });
    const check = checkScriptOutput(model(), JSON.parse(JSON.stringify(out)));
    expect(check.kind === "edits" && check.batches.map((b) => b.status)).toEqual(["checked"]);
  });

  it("a type the model already has goes by id alone", async () => {
    const [place] = steps(await run(placeWc, model(true)));
    expect(place).toMatchObject({ type: "place_part", typeId: WC });
    expect(place && "partType" in place ? place.partType : undefined).toBeUndefined();
  });

  it("an id that is neither in the model nor in the library still gets the kernel's own refusal", async () => {
    const typo = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
      equipment.place(ctx, { level: "L1", type: "builtin:no-such-part@1", at: { x: units.ft(0), y: units.ft(0) } });
    } });
    await expect(run(typo, model())).rejects.toThrow(/builtin:no-such-part@1 isn't in this model yet/);
  });

  it("the kit offers native sheet sets, and a script creates one when peers support documents:sheet_sets", async () => {
    expect("sheetSet" in kit.documents).toBe(true);
    expect(kit.scriptCommands().map((c) => c.type)).toEqual(expect.arrayContaining(["create_sheet_set", "update_sheet_set", "delete_sheet_set"]));
    const direct = defineScript({ kind: "layout", reads: { kinds: ["sheet", "sheet_set"] }, parameters: {}, run(ctx) {
      ctx.edit({ type: "create_sheet_set", setId: "set-1", name: "Permit set", sheetIds: [] });
    } });
    // Without the peer feature, the write is refused clearly.
    await expect(run(direct, model())).rejects.toThrow(/older version/);
    // With documents:sheet_sets advertised, the command previews and checks cleanly.
    const out = await runScript(direct, {
      slice: sliceModel(model(), direct.manifest.reads, [], [DOCUMENTS_SHEET_SETS_FEATURE]),
      values: {},
      scriptHash: `sha256:${"2".repeat(64)}`,
    });
    const check = checkScriptOutput(model(), JSON.parse(JSON.stringify(out)), { features: [DOCUMENTS_SHEET_SETS_FEATURE] });
    expect(check.kind === "edits" && check.batches.map((b) => b.status)).toEqual(["checked"]);
  });

  it("the kit offers no library view command, and the way it names instead works", async () => {
    expect(kit.scriptCommands().map((c) => c.type)).not.toContain("insert_library_view");
    const direct = defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
      ctx.edit({ type: "insert_library_view", viewId: "v", idPrefix: "lib", item: { itemId: "roof-curb", revision: 1, contentHash: "sha256:0", body: {} } });
    } });
    await expect(run(direct, model())).rejects.toThrow(/isn't built yet, so a script can't make one\. Make a view with documents\.detailView and draw the detail on it with documents\.placeDetailAssembly/);
    expect(kit.scriptRefusalOf(await run(direct, model()).catch((e: unknown) => e))).toEqual({ kernel_code: "invalid_value", element_ids: [] });
    const instead = defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
      const view = kit.documents.detailView(ctx, { name: "Roof curb", scale: 10 });
      kit.documents.placeDetailAssembly(ctx, view, { id: "roof-curb", name: "Roof curb", discipline: "architecture", category: "Roof", widthMm: 600, heightMm: 300, items: [{ id: "curb", kind: "rect", points: [{ x: 0, y: 0 }, { x: 600, y: 300 }] }] });
    } });
    const output = JSON.parse(JSON.stringify(await run(instead, model()))) as { batches: { commands: { type: string }[] }[] };
    expect(output.batches.flatMap((b) => b.commands.map((c) => c.type))).toEqual(["create_view", "add_drawing_item"]);
    const check = checkScriptOutput(model(), output);
    expect(check.kind === "edits" && check.batches.map((b) => b.status)).toEqual(["checked"]);
  });
});
