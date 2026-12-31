/** @jest-environment node */
import { feederCellEdit, feederTypeField, feederTypeOf, type FeederTypeEntry } from "@permitzip/bim-pack-electrical";
import { builtinFormTemplate, evaluateFormSchedule, fieldText } from "@permitzip/bim-kernel";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const type: FeederTypeEntry = {
  type: "feeder_type", mark: "F225", poles: 3, ratingA: 225, description: "Distribution",
  conductors: { sets: 2, phaseSize: "4/0", neutralSize: "4/0", groundSize: "4", material: "cu" },
  insulation: "THHN", conduit: { type: "EmT", tradeSize: "2-1/2" }, conduitBelowGrade: { type: "pvc80", tradeSize: "3" },
  basis: { source: "engineer", text: "Checked", cite: ["E-101"] },
};

function fixture(entry = type) {
  const b = referenceDistribution();
  b.ok({ type: "save_catalog_entry", entry });
  const cell = (field: string) => feederCellEdit(b.head.elements, " f225 ", field)!;
  const edit = (field: string, draft: string) => {
    const command = cell(field).command(draft);
    if (typeof command === "string") throw new Error(command);
    expect(command.type).toBe("save_catalog_entry");
    b.ok(command);
    return feederTypeOf(b.head.elements, type.mark);
  };
  return { b, cell, edit };
}

describe("feeder schedule cells", () => {
  it("uses the printed value and never offers a writer for a count or an uncatalogued mark", () => {
    const { b, cell } = fixture();
    for (const field of ["mark", "description", "sets", "material", "ground", "conductors", "conductors_bracketed", "conduit_above_grade", "conduit_below_grade"]) {
      const editor = cell(field);
      expect(editor.rawValue).toBe(feederTypeField(b.head.elements, type.mark, field).text);
      expect(editor.command(editor.rawValue)).toEqual({ type: "save_catalog_entry", entry: type });
    }
    expect(cell("feeders")).toBeNull();
    expect(cell("breaker")).toBeNull();
    expect(feederCellEdit(b.head.elements, "F100T", "mark")).toBeNull();
  });

  it("reads a feeder remarks column through the same field the editor writes", () => {
    const { b, cell, edit } = fixture();
    const read = (field: string) => feederTypeField(b.head.elements, type.mark, field).text;
    expect(read("remarks")).toBe(cell("remarks").rawValue);
    edit("remarks", "  North distribution  ");
    expect(read("remarks")).toBe("North distribution");
    expect(read("description")).toBe(read("remarks"));
    b.ok({ type: "undo", revision: b.head.revision });
    expect(read("remarks")).toBe(type.description);
  });

  it("keeps the set count outside a complete bracketed group through a schedule edit", () => {
    const { b, cell, edit } = fixture();
    const field = "conductors_bracketed";
    expect(feederTypeField(b.head.elements, type.mark, field).text).toBe("2 sets of [4#4/0, #4 G]");
    expect(edit(field, "3 SETS OF [3#350, #2/0 N, #2 G]")?.conductors).toEqual({
      ...type.conductors, sets: 3, phaseSize: "350", neutralSize: "2/0", groundSize: "2",
    });
    expect(feederTypeField(b.head.elements, type.mark, field).text).toBe("3 sets of [3#350, #2/0 N, #2 G]");
    expect(cell("conductors").rawValue).toBe("3 sets of 3#350, #2/0 N, #2 G");
    edit("conductors", "1 set of [4#250, #4 G]");
    expect(cell(field).rawValue).toBe("[4#250, #4 G]");
    expect(edit(field, "[4#300, #4 G]")?.conductors.sets).toBe(1);
  });

  it("rejects partial, nested and misplaced brackets without applying an edit", () => {
    const { cell } = fixture();
    for (const draft of ["2 sets of [4#400], #4 G", "[4#400", "4#400]", "[[4#400]]", "[2 sets of 4#400]", "[400]"]) {
      expect(typeof cell("conductors").command(draft)).toBe("string");
    }
  });

  it("renames once for all links, retains overrides, refuses collisions and undoes in one revision", () => {
    const { b, cell } = fixture();
    const override = { ...type.conductors, phaseSize: "500" };
    b.ok({ type: "save_catalog_entry", entry: { ...type, mark: "F 400" } });
    expect(cell("mark").command(" f   400 ")).toMatch(/already/i);
    expect(cell("name").command(" f100t ")).toMatch(/already/i);
    b.ok({ type: "edit_service_link", linkId: "f-t1", electrical: { feederType: "F225", conductors: override } });
    const revision = b.head.revision;
    const cmd = cell("mark").command("F300");
    expect(cmd).toEqual({ type: "save_catalog_entry", replaces: "F225", entry: { ...type, mark: "F300" } });
    if (typeof cmd === "string") throw new Error(cmd);
    b.ok(cmd);
    expect(b.head.revision).toBe(revision + 1);
    expect(b.el("f-h1")).toMatchObject({ electrical: { feederType: "F300" } });
    expect(b.el("f-t1")).toMatchObject({ electrical: { feederType: "F300", conductors: override } });
    b.ok({ type: "undo", revision: b.head.revision });
    expect(feederTypeOf(b.head.elements, "F225")).toEqual(type);
    expect(b.el("f-t1")).toMatchObject({ electrical: { feederType: "F225", conductors: override } });
  });

  it("patches only the requested details and preserves custom and below-grade raceways", () => {
    const { edit, cell } = fixture();
    const custom = { ...type, conduit: { type: "Steel X", tradeSize: "1-1/2" } };
    expect(edit("conduit_above_grade", '1-1/2" Steel X')).toEqual(custom);
    expect(edit("description", "Revised")).toEqual({ ...custom, description: "Revised" });
    expect(edit("conduit_below_grade", "2 in PVC Sch 40")?.conduitBelowGrade).toEqual({ type: "pvc40", tradeSize: "2" });
    expect(edit("conduit_above_grade", "3 in RMC")?.conduit).toEqual({ type: "RMC", tradeSize: "3" });
    expect(edit("conduit_above_grade", "")?.conduit).toBeNull();
    expect(cell("conduit").rawValue).toBe("2 in PVC Sch 40");
    expect(edit("conduit", "")?.conduitBelowGrade).toBeNull();
    expect(edit("material", "Al")?.conductors).toEqual({ ...type.conductors, material: "al" });
    expect(edit("material", "cu")?.conductors).toEqual(type.conductors);
    expect(edit("sets", "3")?.conductors).toEqual({ ...type.conductors, sets: 3 });
    expect(edit("ground", "#2")?.conductors.groundSize).toBe("2");
    expect(edit("ground", "")?.conductors).not.toHaveProperty("groundSize");
  });

  it("treats bare sizes as phase edits, with an explicit count for a matching neutral", () => {
    const { edit, cell } = fixture();
    expect(edit("conductors", "350")).toEqual({ ...type, conductors: { ...type.conductors, phaseSize: "350" } });
    expect(cell("conductors").rawValue).toBe("2 sets of 3#350, #4/0 N, #4 G");
    expect(edit("conductors", "3#500, #2/0 N")?.conductors).toEqual({ ...type.conductors, phaseSize: "500", neutralSize: "2/0" });
    expect(edit("conductors", "3 sets of 4#250, #2 G")).toEqual({
      ...type, conductors: { sets: 3, phaseSize: "250", neutralSize: "250", groundSize: "2", material: "cu" },
    });
  });

  it("respects a two-pole catalog choice with no neutral", () => {
    const { edit, cell } = fixture({ ...type, poles: 2, conductors: { sets: 1, phaseSize: "2", neutralCount: 0, material: "cu" } });
    expect(edit("conductors", "2#4")?.conductors).toEqual({ sets: 1, phaseSize: "4", neutralCount: 0, material: "cu" });
    expect(cell("conductors").command("4#4")).toMatch(/2 poles/);
    expect(edit("conductors", "3#4, #8 G")?.conductors).toEqual({ sets: 1, phaseSize: "4", neutralSize: "4", groundSize: "8", material: "cu" });
  });

  it("does not mistake a trailing fraction for a raceway type", () => {
    const { cell, edit } = fixture();
    for (const draft of ["2 1/2", "2 1/0 EMT", "2 1/2 in.", "2 1/2″"]) {
      expect(cell("conduit").command(draft)).toEqual(expect.any(String));
    }
    expect(edit("conduit", "2 1/2 in EMT")?.conduit).toEqual({ tradeSize: "2 1/2", type: "EmT" });
    expect(edit("conduit_below_grade", "1 1/4 PVC Sch 80")?.conduitBelowGrade).toEqual({ tradeSize: "1 1/4", type: "pvc80" });
  });

  it("rejects malformed drafts and ambiguous counts without changing the model", () => {
    const { b, cell } = fixture();
    const model = b.head;
    for (const [field, draft] of [
      ["mark", ""], ["description", "x".repeat(161)], ["material", "steel"], ["sets", "0"], ["sets", "1.5"],
      ["ground", "Z"], ["conduit_above_grade", "EMT"], ["conduit_below_grade", "2 in"],
      ["conductors", ""], ["conductors", "3#4/0"], ["conductors", "4#350, #4 N"], ["conductors", "21 sets of 4#250"],
      ["conductors", "4#350, #2 G, #4 G"], ["conductors", "4#350, typo"], ["conductors", "2#4/0"],
    ] as const) {
      expect(cell(field).command(draft)).toEqual(expect.any(String));
    }
    expect(b.head).toBe(model);
  });
});

it("keeps switchboard conductors consistent with feeder types across edits and overrides", () => {
  const { b, edit } = fixture({ ...type, conductors: { sets: 2, phaseSize: "250", groundSize: "4", material: "al", neutralCount: 0 } });
  const def = { kind: "switchboard" as const, elementId: "mdp", template: builtinFormTemplate("switchboard"), rules: "nec-2023" };
  const wire = () => evaluateFormSchedule(b.head, def).grid.rows[0]?.[7];
  const field = (path: string) => fieldText(b.head.elements, "f-h1", path, { rules: "nec-2023" });
  expect(field("material")).toBe("AL");
  expect(field("wire_size")).toBe("#250");
  expect(field("wire")).toBe("2 sets of 3#250, #4 G");
  expect(wire()).toBe(field("wire"));
  expect(fieldText(b.head.elements, "h1", "supply.conductors")).toBe("(2) SETS 3#250 AL, 1#4 G");
  edit("conductors", "3#350, #4 G");
  expect(wire()).toBe("2 sets of 3#350, #4 G");
  b.ok({ type: "undo", revision: b.head.revision });
  expect(wire()).toBe("2 sets of 3#250, #4 G");
  b.ok({ type: "edit_service_link", linkId: "f-h1", electrical: { ratingA: 225, feederType: type.mark,
    conductors: { sets: 1, phaseSize: "4/0", neutralSize: "1", groundSize: "2", material: "cu" } } });
  expect(wire()).toBe("3#4/0, #1 N, #2 G");
  expect(field("material")).toBe("CU");
});

it("does not add a fourth conductor when the catalog leaves the neutral unrecorded", () => {
  const { b } = fixture({ ...type, conductors: { sets: 2, phaseSize: "250", groundSize: "4", material: "al" } });
  const wire = () => fieldText(b.head.elements, "f-h1", "wire", { rules: "nec-2023" });
  const typeWire = () => feederTypeField(b.head.elements, type.mark, "conductors").text;
  expect(wire()).toBe("2 sets of 3#250, #4 G");
  expect(wire()).toBe(typeWire());
  expect(fieldText(b.head.elements, "h1", "supply.conductors")).toBe("(2) SETS 3#250 AL, 1#4 G");
  expect(feederTypeOf(b.head.elements, type.mark)?.conductors.neutralCount).toBeUndefined();
  b.ok({ type: "save_catalog_entry", entry: type });
  expect(wire()).toBe("2 sets of 4#4/0, #4 G");
  expect(wire()).toBe(typeWire());
});
