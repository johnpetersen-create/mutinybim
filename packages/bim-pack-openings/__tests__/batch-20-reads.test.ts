/** @jest-environment node */
// Batch 20 (#447): the script entry points as add-on reads (PACK_READ_POINT), so a sealed script calls them with
// ctx.read("openings.*", input) on a model that pins the add-on, and the package exports `addOnPack` for a host's
// opt-in list. Each read is run the way ctx.read runs it: looked up in the model's pack set and given the model. All
// values are made up.
import { withPackSet } from "@permitzip/bim-pack";
import { PACK_READ_POINT, PackSet, activePackSet, isPackRefusal } from "@permitzip/bim-kernel/packs";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { OPENINGS_PACK, OPENINGS_READ_IDS, OPENINGS_SHOWCASE_TABLE_IDS, addOnPack, openings, openingsShowcaseCommands } from "../src";
import { apply, door, emptyModel, level, openingsSet, wall } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("b20-reads"), [level]);
const model: ModelState = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
const STAIR = { doorType: "DT-HM-FR-60-SYS", frameType: "FT-HM-FR-60-SYS", hardwareSet: "HW-AC-STC46-98-9975-PANIC", securityType: "SEC-NONE", fire: "yes", fireRating: "60 min", egress: "yes" };

/** What ctx.read does: find the read in the pack set and run it on the model. */
function read(id: string, input: unknown, m: ModelState = model, packs: PackSet = set, scope?: { holdsAll(kind: string): boolean }): unknown {
  return withPackSet(packs, () => {
    const def = activePackSet().items(PACK_READ_POINT).find((r) => r.id === id) as { run(m: ModelState, i: unknown, s?: unknown): unknown } | undefined;
    if (!def) throw new Error(`no read ${id}`);
    return def.run(m, input, scope);
  });
}
const refusal = (out: unknown): string => {
  expect(isPackRefusal(out)).toBe(true);
  return (out as { refused: string }).refused;
};
/** The model with only the elements a slice would carry: `keep` decides. */
const sliced = (keep: (el: BimElement) => boolean): ModelState => ({ ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([, el]) => keep(el))) });

describe("the add-on reads", () => {
  it("addOnPack is the pack, and it contributes its reads", () => {
    expect(addOnPack).toBe(OPENINGS_PACK);
    const ids = withPackSet(set, () => activePackSet().items(PACK_READ_POINT).map((r) => r.id)).filter((id) => id.startsWith("openings."));
    expect(ids.sort()).toEqual([...OPENINGS_READ_IDS].sort());
    expect([...OPENINGS_READ_IDS].sort()).toEqual(["openings.access_gaps", "openings.check", "openings.check_door", "openings.closure_label", "openings.door_rating_handover", "openings.read_part", "openings.records", "openings.rule_tiers", "openings.showcase_commands", "openings.sort_findings"]);
  });

  it("a model whose pack set doesn't hold the add-on has none of them", () => {
    const without = withPackSet(PackSet.create([]), () => activePackSet().items(PACK_READ_POINT).map((r) => r.id));
    expect(without.filter((id) => id.startsWith("openings."))).toEqual([]);
  });

  it("reports selected rating annotations and refuses an unknown reading method", () => {
    const input = { doors: [{ elementId: "op-door-2", readBy: "visual" }, { elementId: "op-door-3" }] };
    expect(read("openings.door_rating_handover", input)).toMatchObject({ doors: [
      { mark: "OP-2", readBy: "visual", status: "explicit_not_rated", rating: null },
      { mark: "OP-3", readBy: "not_recorded", status: "unannotated", rating: null },
    ] });
    expect(refusal(read("openings.door_rating_handover", { doors: [{ elementId: "op-door-2", readBy: "guessed" }] }))).toContain("readBy");
  });

  describe("openings.check", () => {
    it("returns what openings.check returns", () => {
      expect(read("openings.check", STAIR)).toStrictEqual(openings.check(STAIR));
    });
    it("refuses a misspelt field or a field that isn't text, naming it", () => {
      expect(refusal(read("openings.check", { doorTyp: "DT-HM-FR-60-SYS" }))).toMatch(/doorTyp/);
      expect(refusal(read("openings.check", { doorType: 7 }))).toMatch(/doorType/);
      expect(refusal(read("openings.check", "DT-HM-FR-60-SYS"))).toMatch(/object/);
    });
  });

  describe("openings.check_door", () => {
    it("returns the door's check, as openings.checkDoor does", () => {
      expect(read("openings.check_door", { elementId: "op-door-3" })).toStrictEqual({ elementId: "op-door-3", check: openings.checkDoor(model, "op-door-3") });
      const c = (read("openings.check_door", { elementId: "op-door-3" }) as { check: { results: { gate: string; level: string }[] } }).check;
      expect(c.results.find((r) => r.gate === "weathering_state_unrecorded")?.level).toBe("unknown");
    });
    it("a door with no library field, or an element that isn't a door, gives check null and says why", () => {
      const m = apply(set, model, [wall("W-9", 30), door("D-9", "W-9", {})]);
      expect(read("openings.check_door", { elementId: "W-9" }, m)).toStrictEqual({ elementId: "W-9", check: null, why: "W-9 isn't a door" });
      expect(read("openings.check_door", { elementId: "D-9" }, m)).toStrictEqual({ elementId: "D-9", check: null, why: "D-9 fills no opening-library field" });
    });
    it("an element missing from the model refuses with both causes, never just 'doesn't exist' (RA-20)", () => {
      const words = refusal(read("openings.check_door", { elementId: "op-door-3" }, sliced((el) => el.kind !== "opening")));
      expect(words).toMatch(/isn't in what this script reads/);
      expect(words).toMatch(/"opening" to reads\.kinds/);
      expect(words).toMatch(/reads\.ids/);
      expect(words).toMatch(/or there's no element op-door-3 in the model/);
    });
    it("refuses a missing or blank elementId", () => {
      expect(refusal(read("openings.check_door", {}))).toMatch(/elementId/);
      expect(refusal(read("openings.check_door", { elementId: "  " }))).toMatch(/elementId/);
    });
  });

  describe("openings.read_part", () => {
    it("returns what openings.readPart returns", () => {
      expect(read("openings.read_part", { text: "L9080P 06A" })).toStrictEqual(openings.readPart("L9080P 06A"));
    });
    it("refuses a missing or non-text part string", () => {
      expect(refusal(read("openings.read_part", {}))).toMatch(/text/);
      expect(refusal(read("openings.read_part", { text: 9080 }))).toMatch(/text/);
    });
  });

  describe("openings.records", () => {
    it("returns what openings.records returns", () => {
      expect(read("openings.records", { code: " wt-hm-ext-normal " })).toStrictEqual(openings.records(" wt-hm-ext-normal "));
      expect(read("openings.records", { code: "NOT-A-CODE" })).toStrictEqual([]);
    });
    it("refuses a missing or non-text code", () => {
      expect(refusal(read("openings.records", { code: null }))).toMatch(/code/);
    });
  });

  describe("openings.showcase_commands", () => {
    const tables = (cmds: readonly Record<string, unknown>[]) => cmds.filter((c) => c.type === "save_catalog_entry" && /table$/.test(String((c.entry as { type?: string }).type))).map((c) => (c.entry as { id: string }).id);

    it("reads the model it's given: on a model that has the tables, it adds none (batch 18's once per model)", () => {
      const out = read("openings.showcase_commands", { levelId: "L1", idPrefix: "b" }) as { commands: Record<string, unknown>[] };
      expect(out.commands).toStrictEqual(openings.showcaseCommands({ levelId: "L1", idPrefix: "b", elements: model.elements }));
      expect(tables(out.commands)).toEqual([]);
    });
    it("on a model whose records it can see, without tables, it adds both example tables once", () => {
      const withSet = apply(set, base, [{ type: "save_catalog_entry", entry: { type: "openings.hardware_set", id: "hs-x", name: "X", closingDevice: "closer", latching: "positive_latch", holdOpen: "none", pairHardware: "none", handed: "RH" } }]);
      const out = read("openings.showcase_commands", { levelId: "L1" }, withSet) as { commands: Record<string, unknown>[] };
      expect(tables(out.commands)).toEqual([OPENINGS_SHOWCASE_TABLE_IDS.rating, OPENINGS_SHOWCASE_TABLE_IDS.exit]);
    });
    it("adds both example tables to a standalone preview with a confirmed empty catalog", () => {
      const out = read("openings.showcase_commands", { levelId: "L1" }, base, set, { holdsAll: () => true }) as { commands: Record<string, unknown>[] };
      expect(tables(out.commands)).toEqual([OPENINGS_SHOWCASE_TABLE_IDS.rating, OPENINGS_SHOWCASE_TABLE_IDS.exit]);
    });
    it("without a scope or any visible catalog records, it refuses rather than guess", () => {
      const words = refusal(read("openings.showcase_commands", { levelId: "L1" }, sliced((el) => el.kind !== "service_catalog")));
      expect(words).toMatch(/can't see the model's catalog records/);
      expect(words).toMatch(/"service_catalog" to reads\.kinds/);
      expect(words).toMatch(/tables: "add"/);
    });
    it('tables: "add" adds both, and "never" adds none, without reading records', () => {
      const bare = sliced((el) => el.kind === "level");
      expect(tables((read("openings.showcase_commands", { levelId: "L1", tables: "add" }, bare) as { commands: Record<string, unknown>[] }).commands)).toEqual([OPENINGS_SHOWCASE_TABLE_IDS.rating, OPENINGS_SHOWCASE_TABLE_IDS.exit]);
      expect(tables((read("openings.showcase_commands", { levelId: "L1", tables: "never" }, bare) as { commands: Record<string, unknown>[] }).commands)).toEqual([]);
    });
    it("trusts the host's scope: a slice that doesn't hold every catalog record is refused, even when it sees one (#771)", () => {
      // A script that pulled in one catalog record by id sees a record but not all of them: replaying the tables could
      // add a second pair or overwrite saved ones, so the read refuses and says how to fix the script.
      const partial = { holdsAll: (kind: string) => kind !== "service_catalog" };
      const words = refusal(read("openings.showcase_commands", { levelId: "L1" }, model, set, partial));
      expect(words).toMatch(/reads\.kinds/);
      expect(words).toMatch(/service_catalog/);
      // Asked plainly, the same script still gets its commands.
      expect(isPackRefusal(read("openings.showcase_commands", { levelId: "L1", tables: "never" }, model, set, partial))).toBe(false);
      // A whole-model scope answers as before.
      expect(isPackRefusal(read("openings.showcase_commands", { levelId: "L1" }, model, set, { holdsAll: () => true }))).toBe(false);
    });

    it("refuses a level it can't see, with both causes, and a bad input", () => {
      const words = refusal(read("openings.showcase_commands", { levelId: "L1" }, sliced((el) => el.kind !== "level")));
      expect(words).toMatch(/Level L1 isn't in what this script reads/);
      expect(words).toMatch(/reads\.levels/);
      expect(refusal(read("openings.showcase_commands", { levelId: "L1", tables: "sometimes" }))).toMatch(/tables/);
      expect(refusal(read("openings.showcase_commands", { idPrefix: "x" }))).toMatch(/levelId/);
      expect(refusal(read("openings.showcase_commands", { levelId: "L1", origin: { x: "0", y: 0 } }))).toMatch(/origin/);
    });
  });

  it("a read's result is the caller's own: editing it doesn't change the next read", () => {
    const a = read("openings.records", { code: "WT-HM-EXT-NORMAL" }) as { record: { description: string } }[];
    a[0]!.record.description = "SCRIBBLED";
    expect((read("openings.records", { code: "WT-HM-EXT-NORMAL" }) as { record: { description: string } }[])[0]!.record.description).not.toBe("SCRIBBLED");
  });

  it("the tier reads (#879 review): a sealed script orders findings safety first, other fields kept, another add-on's rule untiered", () => {
    const tiers = read("openings.rule_tiers", { rules: ["openings.lib_model_conflict", "openings.door_rating_mismatch", "someone.else"] }) as { rules: { rule: string; tier: string }[] };
    expect(tiers.rules.map((r) => [r.rule, r.tier])).toEqual([["openings.door_rating_mismatch", "life_safety"], ["openings.lib_model_conflict", "coordination"]]);
    const out = read("openings.sort_findings", {
      findings: [
        { id: "f1", rule: "someone.else", severity: "error", message: "kept" },
        { id: "f2", rule: "openings.lib_model_conflict", severity: "error" },
        { id: "f3", rule: "openings.door_rating_mismatch", severity: "warning" },
      ],
    }) as { findings: { id: string; tier: string | null; message?: string }[] };
    expect(out.findings.map((f) => [f.id, f.tier])).toEqual([["f3", "life_safety"], ["f1", null], ["f2", "coordination"]]);
    expect(out.findings.find((f) => f.id === "f1")?.message).toBe("kept");
    expect(read("openings.sort_findings", { findings: [{ id: "x", rule: "r", severity: "fatal" }] })).toMatchObject({ refused: expect.stringContaining("openings.sort_findings input") });
  });
});
