/**
 * @jest-environment node
 *
 * A deck note on something drawn as a slab. It is refused until somebody says what the slab is, and what they say is
 * checked against what the slab holds.
 */
import { buildSheetSceneFor, sceneToSvg, type Command, type ModelState, type Slab } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { building, documents, type ScriptContext } from "@permitzip/bim-script";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { apply, edit, failure, floor, ft, inch } from "../../bim-pack-structural/__tests__/fixtures/steel-deck";

type Body = (ctx: ScriptContext) => void;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const slab = (id: string, x: number, inches: number, extra: object = {}): Body => (ctx) =>
  void building.floor(ctx, { id, level: "L2", points: [at(x, 40), at(x + 30, 40), at(x + 30, 60), at(x, 60)], thickness: inch(inches), ...extra });
const record = (m: ModelState, id: string) => m.elements[id] as Slab & { readonly values?: Record<string, unknown> };
const deck = (id: string, spec: Parameters<typeof building.annotateDeck>[2]): Body => (ctx) => building.annotateDeck(ctx, id, spec);
const printed = (m: ModelState) => withModelStatePacks(m, () => sceneToSvg(buildSheetSceneFor(m, "S", { projectName: "Test" })).replace(/<[^>]+>/g, " ").replace(/&quot;/g, `"`).replace(/\s+/g, " "));

let base: ModelState;
beforeAll(async () => {
  base = await edit(await floor({ holes: [] }), (ctx) => {
    slab("CONC", 0, 5, { material: "architecture.concrete_slab" })(ctx);
    slab("THICK", 40, 5)(ctx);
    slab("THIN", 80, 1.5)(ctx);
    slab("OAK", 120, 1.5, { material: "architecture.oak" })(ctx);
    building.floor(ctx, { id: "ROOF", level: "L2", points: [at(160, 40), at(190, 40), at(190, 60), at(160, 60)], thickness: inch(1.5), classId: "struct.roof_deck", spanDirectionDeg: 0 });
    building.annotateSlab(ctx, "CONC", { barSize: "#4", barSpacing: inch(12), barDirection: "EW", barLayer: "top" });
    documents.planView(ctx, { id: "P", name: "Plan", level: "L2", scale: 96, discipline: "structure" });
    const sheet = documents.sheet(ctx, { id: "S", number: "S-1", name: "Decks" });
    documents.place(ctx, sheet, "P", { x: inch(17), y: inch(11) });
  });
}, 100000);

describe("a deck note on a slab", () => {
  it("is refused with what the slab is and what to say, and changes nothing", async () => {
    for (const id of ["CONC", "THICK"]) expect(await failure(base, deck(id, { gauge: "22" }))).toMatch(new RegExp(`${id} is a concrete slab, not a structural deck .*as: "slab_on_deck".*building\\.annotateSlab`));
    expect(await failure(base, deck("THIN", { gauge: "22" }))).toMatch(/THIN is not a structural deck: nothing says so.*as: "roof_deck" or "floor_deck"/);
    expect(await failure(base, deck("wW-1", { as: "roof_deck" }))).toMatch(/is a wall, not a slab/);
    expect(await failure(base, deck("THIN", { as: "deck" as never }))).toMatch(/as is "roof_deck", "floor_deck", "slab_on_deck"/);
  });

  it("goes on a concrete slab stated to be on metal deck, which stays the same slab", async () => {
    const m = await edit(base, deck("CONC", { as: "slab_on_deck", spanDirectionDeg: 90, profile: "1.5VL", gauge: "20", reference: "S0.02" }));
    const [was, now] = [record(base, "CONC"), record(m, "CONC")];
    expect({ ...now, values: was.values, placement: was.placement }).toEqual(was);
    expect(now.placement).toEqual({ ...was.placement, spanDirectionDeg: 90 });
    expect(now.values).toEqual({ ...was.values, "struct.slab_on_deck": "yes", "struct.deck_profile": "1.5VL", "struct.deck_gauge": "20", "struct.deck_reference": "S0.02" });
    expect(printed(base)).toMatch(/5" CONC SLAB REINF WITH #4 AT 12" OC EW TOP/);
    const text = printed(m);
    expect(text).toMatch(/CONC SLAB REINF WITH #4 AT 12" OC EW TOP ON 1\.5VL 20 GA MTL DECK REF GENERAL NOTES ON SHT S0\.02 \(TOTAL SLAB THICKNESS = 5"\)/);
    expect(text).toMatch(/TOSC EL = /);
    // A later note needs no second statement, and one nobody described prints a blank, never a guess.
    expect(record(await edit(m, deck("CONC", { gauge: "18" })), "CONC").values!["struct.deck_gauge"]).toBe("18");
    expect(printed(await edit(base, deck("CONC", { as: "slab_on_deck" })))).toMatch(/ON ________ MTL DECK/);
  });

  it("goes on a thin slab stated to be bare deck, and never on one that holds concrete, bars, wood or layers", async () => {
    const m = await edit(base, deck("THIN", { as: "roof_deck", spanDirectionDeg: 0, profile: "1.5B", gauge: "22" }));
    const [was, now] = [record(base, "THIN"), record(m, "THIN")];
    expect(now.classId).toBe("struct.roof_deck");
    // Its class is now somebody's word, not a guess the model may take back.
    expect({ ...now, classId: was.classId, classSource: "recognised", values: was.values, placement: was.placement }).toEqual(was);
    expect(printed(m)).toMatch(/1\.5B 22 GA MTL DECK/);
    expect(await failure(base, deck("CONC", { as: "roof_deck" }))).toMatch(/can't be bare steel deck: its material is architecture\.concrete_slab.*as: "slab_on_deck"/);
    expect(await failure(base, deck("THICK", { as: "floor_deck" }))).toMatch(/no steel material and is 5" thick/);
    expect(await failure(base, deck("OAK", { as: "floor_deck" }))).toMatch(/its material is architecture\.oak/);
    expect(await failure(base, deck("OAK", { as: "slab_on_deck" }))).toMatch(/holds no concrete/);
    expect(await failure(base, deck("THIN", { as: "slab_on_deck" }))).toMatch(/holds no concrete/);
    // A deck of a depth that would be a slab stays one: somebody already said so.
    expect(record(await edit(base, deck("ROOF", { as: "roof_deck", gauge: "20" })), "ROOF").values!["struct.deck_gauge"]).toBe("20");
  });

  it("checks concrete before accepting even a matching floor deck class", async () => {
    const older = apply(base, [{ type: "set_element_class", elementIds: ["CONC"], classId: "struct.floor_deck" } as Command]);
    expect(await failure(older, deck("CONC", { as: "floor_deck", gauge: "20" }))).toMatch(/can't be bare steel deck/);
    const noted = await edit(older, deck("CONC", { as: "slab_on_deck", profile: "1.5VL", gauge: "20" }));
    expect(record(noted, "CONC").classId).toBe("struct.floor_deck");
    expect(printed(noted)).toContain("ON 1.5VL 20 GA MTL DECK");
    expect(await failure(noted, deck("CONC", { as: "floor_deck" }))).toMatch(/can't be bare steel deck/);
  });

  it("saves, reopens and undoes in one step", async () => {
    const said = await edit(base, deck("CONC", { as: "slab_on_deck", profile: "1.5VL" }));
    expect(printed(JSON.parse(JSON.stringify(said)) as ModelState)).toBe(printed(said));
    const log = new Log(base);
    const done = log.ok({ type: "set_element_values", elementIds: ["CONC"], values: { "struct.slab_on_deck": "yes" } } as Command);
    expect(record(log.head, "CONC").values!["struct.slab_on_deck"]).toBe("yes");
    log.ok({ type: "undo", revision: done.revision } as Command);
    const plain = ({ version: _v, authoredRev: _r, ...rest }: Slab & { readonly authoredRev?: unknown }) => rest;
    expect(plain(record(log.head, "CONC"))).toEqual(plain(record(base, "CONC")));
  });

  it("leaves every slab and deck nobody named as it was, and prints an undescribed roof deck as before", async () => {
    const m = await edit(base, deck("CONC", { as: "slab_on_deck", profile: "1.5VL" }));
    for (const id of ["THICK", "THIN", "OAK", "ROOF"]) expect(m.elements[id]).toEqual(base.elements[id]);
    expect(printed(base)).toMatch(/________ MTL DECK/);
    const plain = apply(base, [{ type: "set_element_values", elementIds: ["CONC"], values: { "struct.deck_profile": "1.5VL" } } as Command]);
    expect(printed(plain)).toBe(printed(base));
  });
});
