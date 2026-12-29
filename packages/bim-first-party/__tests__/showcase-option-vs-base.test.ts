/** @jest-environment node */
import { drawingCaps } from "@permitzip/bim-kernel";
import {
  applyChangeset, buildSheetSceneFor, canonicalJson, commandSchema, compareElementsToBase, executeCommand, planCommit, renderFieldBlock, sceneToSvg,
  sheetDependsOn, withUpgradePolicy, type Changeset, type ModelState,
} from "@permitzip/bim-kernel";
import { optionVsBaseSheetOptions, optionVsBaseSheetSpec, OPTION_VS_BASE_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed";
import {
  OPTION_VS_BASE_BLOCK, OPTION_VS_BASE_IDS, OPTION_VS_BASE_INTERFACES, OPTION_VS_BASE_OPTIONS, OPTION_VS_BASE_SHEET,
} from "../src/seed/showcase-option-vs-base";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-option-vs-base");
}, 300_000);

function blockText(m: ModelState): string {
  const item = m.elements[OPTION_VS_BASE_BLOCK];
  if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error("Missing the G-978 block.");
  return renderFieldBlock(m, item.block).text;
}
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, OPTION_VS_BASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const rowOf = (text: string, label: string) => text.split("\n").find((l) => l.startsWith(`${label} | `))?.split(" | ") ?? [];

/** A session that commits the way hosts do and can undo. */
class Session {
  readonly log: Changeset[] = [];
  private seq = 0;
  constructor(public head: ModelState) {}
  ok(command: { readonly type: string } & Readonly<Record<string, unknown>>): Changeset {
    const parsed = commandSchema.parse(command);
    this.seq += 1;
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `g978-${this.seq}`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command: parsed }, () => "2026-12-27T00:00:00.000Z", this.log));
    if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return d.changeset;
  }
}

describe("G-978 design options against their base (#2353)", () => {
  it("is one sheet with the live block, and its rows are the kernel comparison of each option worked on the model", () => {
    expect(model.elements[OPTION_VS_BASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-978" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-978")).toHaveLength(1);
    const text = blockText(model);
    // The same answer the kit's comparison gives for each option worked on this model.
    for (const option of OPTION_VS_BASE_OPTIONS) {
      let worked = model;
      for (const c of option.commands) {
        const ran = withUpgradePolicy(() => true, () => executeCommand(worked, commandSchema.parse(c)));
        if (!ran.ok) throw new Error(ran.error.message);
        worked = ran.model;
      }
      const side = (m: ModelState) => Object.fromEntries(OPTION_VS_BASE_IDS.map((id) => [id, m.elements[id] ?? null]));
      const expected = compareElementsToBase(side(model), side(worked), OPTION_VS_BASE_IDS, OPTION_VS_BASE_INTERFACES);
      expect(rowOf(text, option.title)[3]).toBe(expected.changed.map((c) => `${c.id} (${c.categories.join(", ")})`).join("; ") || "none");
    }
    expect(rowOf(text, "d-101")).toEqual(["d-101", "opening D101", "changed: geometry", "unchanged"]);
    expect(rowOf(text, "sp-103")[2]).toBe("changed: parameters");
    expect(rowOf(text, "sp-104")).toEqual(["sp-104", "space 104 DESIGN STUDIO", "unchanged", "changed: parameters"]);
    expect(rowOf(text, "Receiving route")[2]).toMatch(/^touched: .*d-101/);
    expect(rowOf(text, "Receiving route")[3]).toBe("untouched");
    expect(rowOf(text, "East studio").slice(2)).toEqual(["untouched", "touched: sp-104"]);
    expect(text).toContain("(none) | every block option was read");
    const svg = print(model);
    for (const words of ["West service layout", "East service layout", "Receiving route", "DESIGN OPTIONS AGAINST THEIR BASE"]) expect(svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain(drawingCaps(words));
  });

  it("reprints after an edit to a reviewed element and prints exactly as before after undo", () => {
    const s = new Session(model);
    const before = print(model);
    const beforeText = blockText(model);
    const reaches = sheetDependsOn(model, OPTION_VS_BASE_SHEET);
    expect(reaches("sp-103", model.elements["sp-103"])).toBe(true);
    // Renaming reception in the base to the name the west option gives it: the option no longer changes that room.
    const cs = s.ok({ type: "edit_space", spaceId: "sp-103", name: "RECEIVING & BREAK" });
    const afterText = blockText(s.head);
    expect(rowOf(afterText, "sp-103")[2]).toBe("unchanged");
    expect(rowOf(afterText, "sp-103")[1]).toContain("RECEIVING & BREAK");
    expect(print(s.head)).not.toBe(before);
    s.ok({ type: "undo", revision: cs.revision });
    expect(blockText(s.head)).toBe(beforeText);
    expect(print(s.head)).toBe(before);
  });

  it("keeps a comma inside one ID through placement and saved block reload", () => {
    const selected = "room,west";
    const elements = { ...model.elements };
    for (const id of [selected, "room", "west"]) Object.assign(elements, { [id]: { ...model.elements["sp-103"], id } });
    const optionsWithComma = optionVsBaseSheetOptions([{ id: "one", title: "Test", commands: [] }], [selected]);
    const session = new Session({ ...model, elements });
    session.ok({
      type: "add_field_block", itemId: "comma-review", sheetId: OPTION_VS_BASE_SHEET,
      at: { x: 15, y: 180 }, textSize: 1.9,
      block: { template: "Review", title: "REVIEW", calc: { template: OPTION_VS_BASE_SHEET_ID, options: optionsWithComma } },
    });
    const item = session.head.elements["comma-review"];
    if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block?.calc) throw new Error("Missing saved block");
    const saved = JSON.parse(JSON.stringify(item.block)) as typeof item.block;
    expect(renderFieldBlock(session.head, saved).text).toContain(selected + " | ");
    const roundTrip = optionVsBaseSheetSpec(session.head, { options: saved.calc!.options });
    if ("refused" in roundTrip) throw new Error(roundTrip.refused);
    expect(roundTrip.sections!.find(s => s.title === "Reviewed elements")?.rows.map(r => r[0])).toEqual([selected]);
  });

  it("names what it can't read instead of dropping it", () => {
    const ids = Array.from({ length: 60 }, (_, i) => "room-id-" + i);
    const long = optionVsBaseSheetOptions([{ id: "study", title: "Study", commands: Array.from({ length: 8 }, (_, i) => ({ type: "edit_space", spaceId: "sp-103", name: "Reception " + i })) }], ids, [{ id: "area", label: "Area", elementIds: ids }]);
    expect(Object.values(long).every(v => v.length <= 400)).toBe(true);
    const result = optionVsBaseSheetSpec(model, { options: long });
    if ("refused" in result) throw new Error(result.refused);
    expect(result.sections!.find(s => s.title === "Reviewed elements")?.rows).toHaveLength(60);
    expect(result.sections!.find(s => s.title === "Interface groups each option touches")?.rows[0]?.[0]).toBe("Area");
    const options = {
      option1: JSON.stringify({ id: "bad", title: "Bad edit", commands: [{ type: "set_opening_size", elementIds: ["no-such-door"], widthMm: 900 }] }),
      option2: "not json",
      ids: "sp-103,ghost",
      extra: "x",
    };
    const spec = optionVsBaseSheetSpec(model, { options });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(OPTION_VS_BASE_SHEET_ID);
    const sections = Object.fromEntries(spec.sections!.map((sec) => [sec.title, sec.rows]));
    expect(sections["What each option changes"]![0]![4]).toMatch(/edit 1 \(set_opening_size\)/);
    expect(sections["Reviewed elements"]).toEqual([["sp-103", expect.stringContaining("space"), "not compared"], ["ghost", "not in the model", "not compared"]]);
    expect(sections["Not read"]!.map((r) => r[0])).toEqual(["extra", "option2"]);
    expect(optionVsBaseSheetSpec(model, { options: { option1: options.option1 } })).toEqual({ refused: expect.stringMatching(/one to 500 element ids/) });
    expect(optionVsBaseSheetSpec(model, { options: { ids: "sp-103" } })).toEqual({ refused: expect.stringMatching(/at least one option/) });
  });
});
