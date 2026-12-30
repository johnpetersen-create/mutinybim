/**
 * @jest-environment node
 *
 * #918: `IfcBuildingElementPart` skins aggregated into a whole (`IfcRelAggregates`):
 * - Each part carries its unambiguous non-spatial whole (`ImportProduct.partOf`), including when the whole
 *   has no representation of its own (e.g. ArchiCAD multi-skin `IfcCovering` "afdekker", "dakopstand",
 *   "zinkwerk", "muurafdekker").
 * - Unnamed, untyped parts inherit their whole's name instead of a raw IFC GlobalId, sharing a part type for
 *   identical shapes while keeping each skin's own material.
 * - Any `IfcBuildingElementPart` that stays linked reports the whole it belongs to, grouped by whole entity
 *   and name in the report and object evidence.
 * - When the whole (or an ancestor whole) already has a body of its own (e.g. `IfcWall` "dakopstand" with
 *   both a wall body and 5 skin parts), its skins are never duplicated as generic models: they come in with
 *   the converted whole (`stayLinked === 0`) or stay linked naming the whole that already draws them.
 * - Standalone parts, named parts, ambiguous parents, cycles, and duplicate whole GlobalIds preserve safe
 *   control/refusal behavior independent of STEP order.
 */
import {
  activeClassRegistry,
  createRegistryBuilder,
  landImport,
  withUpgradePolicy,
  type BimElement,
} from "@permitzip/bim-kernel";
import { danglingReferences, exportIfc, importIfc, readIfcSource, readStep, scoreIfcImport } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

const opts = {
  model: hostModel(),
  referenceId: "ref",
  sourceKey: "bep",
  sourceId: "v1",
  label: "Multi-skin IFC",
  disciplines: ["architecture"],
};

const ofKind = <K extends BimElement["kind"]>(els: readonly BimElement[], kind: K) =>
  els.filter((e): e is Extract<BimElement, { kind: K }> => e.kind === kind);

const in2x3 = (text: string) => text.replace("FILE_SCHEMA(('IFC4'))", "FILE_SCHEMA(('IFC2X3'))");

/** A closed 5-vertex pyramid faceted brep (neither a box, prism, nor cylinder — forces mesh-file handling). */
function closedPyramidBrep(t: IfcText, length = 1000, width = 300, height = 220, open = false): number {
  const pts = [
    [0, 0, 0], [length, 0, 0], [length, width, 0], [0, width, 0],
    [length / 2, width / 2, height],
  ].map(([x, y, z]) => t.pt(x as number, y as number, z as number));
  // Outward-wound triangular faces (base split into 2 triangles + 4 sloping sides).
  const sides = [
    [0, 2, 1],
    [0, 3, 2],
    [0, 1, 4],
    [1, 2, 4],
    [2, 3, 4],
    [3, 0, 4],
  ];
  const used = open ? sides.slice(0, sides.length - 1) : sides;
  const faces = used.map((side) => {
    const loop = t.add("IFCPOLYLOOP", `(${side.map((i) => `#${pts[i]}`).join(",")})`);
    return t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  return t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${faces.map((f) => `#${f}`).join(",")})`)}`);
}

/** Add an `IfcBuildingElementPart` in either IFC4 (with PredefinedType) or IFC2X3 (without PredefinedType). */
function addPart(
  t: IfcText,
  name: string | null,
  at: readonly [number, number, number],
  shape: number,
  schema: "IFC4" | "IFC2X3",
  material?: string,
): number {
  const rest = schema === "IFC4" ? ".NOTDEFINED." : "";
  const id = t.product("Level 1", "IFCBUILDINGELEMENTPART", name ?? "", at, shape, rest);
  if (material) {
    const mat = t.add("IFCMATERIAL", `'${material}'`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${id}),#${mat}`);
  }
  return id;
}

describe("#918 IfcBuildingElementPart whole attribution and geometry handling", () => {
  it.each(["IFC4", "IFC2X3"] as const)(
    "synthetic #918 repro (%s): shapeless IfcCovering aggregating two unnamed 1000x300x20 mm extrusions",
    (schema) => {
      const t = IfcText.start();
      t.storey("Level 1", 0);
      const covering = t.product("Level 1", "IFCCOVERING", "afdekker", [0, 0, 0], null, "$");
      const s1 = addPart(t, "", [0, 0, 0], t.body([t.extrude(t.rect(1000, 300), 20)]), schema, "Timber");
      const s2 = addPart(t, "", [0, 0, 20], t.body([t.extrude(t.rect(1000, 300), 20)]), schema, "Zinc");
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${covering},(#${s1},#${s2})`);

      const text = schema === "IFC2X3" ? in2x3(t.text()) : t.text();
      const source = readIfcSource(text, opts);
      expect(source.products).toHaveLength(2);
      for (const p of source.products) {
        expect(p.entity).toBe("IfcBuildingElementPart");
        expect(p.partOf).toEqual({
          sourceId: expect.any(String),
          entity: "IfcCovering",
          name: "afdekker",
        });
      }

      const plan = importIfc(text, opts);
      const parts = ofKind(plan.records, "part");
      const types = ofKind(plan.records, "part_type");
      expect(parts).toHaveLength(2);
      // Both identical unnamed skins inherit the whole's name and share one part type instead of raw GlobalIds.
      expect(types).toHaveLength(1);
      expect(types[0]?.definition).toMatchObject({
        category: "generic",
        familyName: "afdekker",
        typeName: "afdekker",
        geometry: [{ kind: "box", size: [1000, 300, 20] }],
        source: { kind: "ifc", entity: "IfcBuildingElementPart", typeName: "afdekker" },
      });
      // Individual skin materials are preserved on each part instance (via material library or oneMaterial attachment).
      expect(plan.report.classes.find((c) => c.classId === "gen.generic_model")).toMatchObject({ converted: 2, linked: [] });
      expect(plan.report.classes.find((c) => c.label === "Building element parts")).toBeUndefined();

      // Round-trip export preserves IfcBuildingElementPart and names its type after the whole.
      const landed = withUpgradePolicy(() => true, () => landImport(opts.model, plan.records)).model;
      const exported = exportIfc({ model: landed, project: { id: "p", name: "P" }, timeStamp: "2026-12-30T00:00:00" });
      const file = readStep(exported.text);
      expect(danglingReferences(file)).toEqual([]);
      const exportedTypes = [...file.entities.values()].filter((e) => e.type === "IFCBUILDINGELEMENTPARTTYPE");
      expect(exportedTypes).toHaveLength(1);
      expect(exportedTypes[0]?.args[2]).toEqual({ kind: "string", value: "afdekker" });
    },
  );

  it("ArchiCAD Schependomlaan pattern (IFC2X3): multi-skin faceted brep coverings group linked reasons by whole and convert with mesh files", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);

    // 7 skins under "afdekker" (5 closed non-prism breps, 1 rectangular extrusion, 1 open broken brep)
    const afdekker = t.product("Level 1", "IFCCOVERING", "afdekker", [0, 0, 0], null, "$");
    const afdekkerSkins = [
      addPart(t, "", [0, 0, 0], t.body([closedPyramidBrep(t, 1200, 300, 140)], "Body", "Brep"), "IFC2X3", "Zinc"),
      addPart(t, "", [0, 0, 140], t.body([closedPyramidBrep(t, 1200, 300, 120)], "Body", "Brep"), "IFC2X3", "Underlayment"),
      addPart(t, "", [0, 0, 260], t.body([closedPyramidBrep(t, 1200, 300, 160)], "Body", "Brep"), "IFC2X3", "Timber"),
      addPart(t, "", [0, 0, 420], t.body([closedPyramidBrep(t, 1200, 300, 150)], "Body", "Brep"), "IFC2X3", "Insulation"),
      addPart(t, "", [0, 0, 570], t.body([closedPyramidBrep(t, 1200, 300, 100)], "Body", "Brep"), "IFC2X3", "Air gap"),
      addPart(t, "", [0, 0, 670], t.body([t.extrude(t.rect(1200, 300), 25)]), "IFC2X3", "Timber"),
      addPart(t, "", [0, 0, 700], t.body([closedPyramidBrep(t, 1200, 300, 140, true)], "Body", "Brep"), "IFC2X3", "Zinc"),
    ];
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${afdekker},(${afdekkerSkins.map((id) => `#${id}`).join(",")})`);

    // 2 skins under "zinkwerk" (closed non-prism breps)
    const zinkwerk = t.product("Level 1", "IFCCOVERING", "zinkwerk", [3000, 0, 0], null, "$");
    const zinkSkins = [
      addPart(t, "", [3000, 0, 0], t.body([closedPyramidBrep(t, 800, 200, 90)], "Body", "Brep"), "IFC2X3", "Zinc"),
      addPart(t, "", [3000, 0, 100], t.body([closedPyramidBrep(t, 800, 200, 90)], "Body", "Brep"), "IFC2X3", "Underlayment"),
    ];
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${zinkwerk},(${zinkSkins.map((id) => `#${id}`).join(",")})`);

    const text = in2x3(t.text());

    // Without mesh files: the 1 rectangular extrusion converts, and the 8 faceted brep skins stay linked grouped by whole!
    const withoutMeshes = importIfc(text, { ...opts, meshFiles: false, collectObjectEvidence: true });
    const genericWithout = withoutMeshes.report.classes.find((c) => c.classId === "gen.generic_model");
    expect(genericWithout?.converted).toBe(1);
    expect(genericWithout?.linked).toEqual(expect.arrayContaining([
      {
        count: 6,
        reason: "it is part of covering “afdekker”; the importer could not verify a matching box, upright prism or cylinder",
      },
      {
        count: 2,
        reason: "it is part of covering “zinkwerk”; the importer could not verify a matching box, upright prism or cylinder",
      },
    ]));
    expect(withoutMeshes.objectEvidence?.rows.some(
      (r) => r.outcome === "linked" && r.entity === "IfcBuildingElementPart" && r.reason.includes("covering “afdekker”"),
    )).toBe(true);

    // With mesh files enabled: all 7 closed slanted breps + 1 extrusion convert named by whole; the 1 open brep stays linked naming "afdekker".
    const withMeshes = importIfc(text, { ...opts, meshFiles: true });
    const genericWith = withMeshes.report.classes.find((c) => c.classId === "gen.generic_model");
    expect(genericWith?.converted).toBe(8);
    expect(genericWith?.linked).toEqual([
      {
        count: 1,
        reason: expect.stringMatching(/^it is part of covering “afdekker”; its shape is a mesh that isn't one closed solid:/),
      },
    ]);
    const partTypes = ofKind(withMeshes.records, "part_type");
    expect(partTypes.map((pt) => pt.definition.typeName).every((n) => n === "afdekker" || n === "zinkwerk")).toBe(true);
  });

  it("when no class takes unclassed elements, linked parts still name their whole instead of bare 'no class in this model takes it'", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const covering = t.product("Level 1", "IFCCOVERING", "muurafdekker", [0, 0, 0], null, "$");
    const s1 = addPart(t, "", [0, 0, 0], t.body([t.extrude(t.rect(1000, 300), 20)]), "IFC4");
    const s2 = addPart(t, "", [0, 0, 20], t.body([t.extrude(t.rect(1000, 300), 20)]), "IFC4");
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${covering},(#${s1},#${s2})`);

    // Empty registry (no takesUnclassed class): parts are unhomed.
    const emptyRegistry = createRegistryBuilder().build();
    const plan = importIfc(t.text(), { ...opts, registry: emptyRegistry });
    expect(plan.report.classes.find((c) => c.label === "Building element parts")).toEqual({
      classId: null,
      label: "Building element parts",
      converted: 0,
      linked: [{ count: 2, reason: "it is part of covering “muurafdekker”; no class in this model takes it" }],
    });
  });

  it.each([true, false])(
    "IfcWall 'dakopstand' with BOTH its own body AND 5 aggregated skin parts: wall converts -> 0 duplicates, 0 linked skins (partsFirst=%s)",
    (partsFirst) => {
      const t = IfcText.start();
      t.storey("Level 1", 0);
      const makeSkins = () =>
        [0, 1, 2, 3, 4].map((i) =>
          addPart(t, "", [0, -100 + i * 50, 0], t.body([t.extrude(t.rect(4000, 50), 1200)]), "IFC2X3", `Skin ${i}`),
        );
      const earlySkins = partsFirst ? makeSkins() : null;
      const wall = t.product("Level 1", "IFCWALL", "dakopstand", [0, 0, 0], t.body([t.extrude(t.rect(4000, 250), 1200)]), ".STANDARD.");
      const skins = earlySkins ?? makeSkins();
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${wall},(${skins.map((id) => `#${id}`).join(",")})`);

      const text = in2x3(t.text());
      const source = readIfcSource(text, opts);
      const skinProducts = source.products.filter((p) => p.entity === "IfcBuildingElementPart");
      expect(skinProducts).toHaveLength(5);
      for (const s of skinProducts) {
        expect(s.physical).toBe(false);
        expect(s.partOf).toEqual({
          sourceId: expect.any(String),
          entity: "IfcWall",
          name: "dakopstand",
          drawnByWhole: { sourceId: expect.any(String), entity: "IfcWall", name: "dakopstand" },
        });
      }

      const plan = importIfc(text, opts);
      expect(ofKind(plan.records, "wall")).toHaveLength(1);
      expect(ofKind(plan.records, "part")).toEqual([]);
      expect(ofKind(plan.records, "part_type")).toEqual([]);
      expect(plan.report.stayLinked).toBe(0);
      const wallId = ofKind(plan.records, "wall")[0]?.id;
      for (const s of skinProducts) expect(plan.converted.get(s.sourceId)).toBe(wallId);

      // Import score accounts for the wall and all 5 skins with zero not_mentioned items.
      const score = scoreIfcImport(text, { fileName: "dakopstand.ifc" });
      expect(score.counts.notMentioned).toBe(0);
      expect(score.counts.linked).toBe(0);
      expect(score.counts.native).toBe(6);
    },
  );

  it("IfcWall 'dakopstand' with its own non-upright body AND 5 skins stays linked -> skins name the wall instead of 'no class takes it'", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    // Leaning wall so kernel.wall refuses it ("it isn't one straight, upright piece").
    const wall = t.product(
      "Level 1",
      "IFCWALL",
      "dakopstand",
      [0, 0, 0],
      t.body([t.extrude(t.rect(4000, 250), 1200, null, [0.4, 0, 1])]),
      ".STANDARD.",
    );
    const skins = [0, 1, 2, 3, 4].map((i) =>
      addPart(t, "", [0, -100 + i * 50, 0], t.body([t.extrude(t.rect(4000, 50), 1200)]), "IFC4"),
    );
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${wall},(${skins.map((id) => `#${id}`).join(",")})`);

    const plan = importIfc(t.text(), { ...opts, collectObjectEvidence: true });
    expect(ofKind(plan.records, "wall")).toEqual([]);
    expect(ofKind(plan.records, "part")).toEqual([]);
    expect(plan.report.classes.find((c) => c.classId === "arch.wall")?.linked).toHaveLength(1);
    expect(plan.report.classes.find((c) => c.label === "Building element parts")).toEqual({
      classId: null,
      label: "Building element parts",
      converted: 0,
      linked: [
        {
          count: 5,
          reason: "it is part of wall “dakopstand”, which already has a shape of its own and stays on the linked model",
        },
      ],
    });
    expect(plan.objectEvidence?.rows.filter(
      (r) => r.outcome === "linked" && r.entity === "IfcBuildingElementPart",
    )).toHaveLength(5);
  });

  it("nested assembly under a drawn wall follows the drawn ancestor wall both when converting and when staying linked", () => {
    const makeNested = (leaning: boolean) => {
      const t = IfcText.start();
      t.storey("Level 1", 0);
      const wall = t.product(
        "Level 1",
        "IFCWALL",
        "Parapet",
        [0, 0, 0],
        t.body([t.extrude(t.rect(4000, 200), 1000, null, leaning ? [0.4, 0, 1] : [0, 0, 1])]),
        ".STANDARD.",
      );
      const asm = t.product("Level 1", "IFCELEMENTASSEMBLY", "Skins", [0, 0, 0], null, ".NOTDEFINED.");
      const skin = addPart(t, "", [0, 0, 0], t.body([t.extrude(t.rect(4000, 50), 1000)]), "IFC4");
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${wall},(#${asm})`);
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${asm},(#${skin})`);
      return t.text();
    };

    const okPlan = importIfc(makeNested(false), opts);
    expect(ofKind(okPlan.records, "wall")).toHaveLength(1);
    expect(ofKind(okPlan.records, "part")).toEqual([]);
    expect(okPlan.report.classes.find((c) => c.label === "Building element parts")?.linked).toEqual([]);

    const linkedPlan = importIfc(makeNested(true), opts);
    expect(ofKind(linkedPlan.records, "wall")).toEqual([]);
    expect(ofKind(linkedPlan.records, "part")).toEqual([]);
    expect(linkedPlan.report.classes.find((c) => c.label === "Building element parts")?.linked).toEqual([
      {
        count: 1,
        reason: "it is part of wall “Parapet”, which already has a shape of its own and stays on the linked model",
      },
    ]);
  });

  it.each([false, true])("never duplicates a skin with conflicting drawn and undrawn parents, reversed=%s", (reversed) => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const wall = t.product("Level 1", "IFCWALL", "Wall", [0, 0, 0], t.body([t.extrude(t.rect(4000, 250), 1200)]), ".STANDARD.");
    const bare = t.product("Level 1", "IFCCOVERING", "Cap", [0, 0, 0], null, "$");
    const skin = addPart(t, "", [0, 0, 0], t.body([t.extrude(t.rect(4000, 50), 1200)]), "IFC4");
    for (const owner of reversed ? [bare, wall] : [wall, bare]) {
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${owner},(#${skin})`);
    }
    const text = t.text();
    const part = readIfcSource(text, opts).products.find((p) => p.entity === "IfcBuildingElementPart")!;
    expect(part.partOf).toBeUndefined();
    const plan = importIfc(text, opts);
    expect(ofKind(plan.records, "wall")).toHaveLength(1);
    expect(ofKind(plan.records, "part")).toHaveLength(0);
    expect(plan.converted.has(part.sourceId)).toBe(false);
    // The empty covering stays linked too.
    expect(plan.report.stayLinked).toBe(2);
  });

  it("does not treat a spatial container as the physical whole of a part", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const space = t.product("Level 1", "IFCSPACE", "Room 101", [0, 0, 0], null, ".ELEMENT.,.INTERNAL.,$");
    const skin = addPart(t, "", [0, 0, 0], t.body([t.extrude(t.rect(4000, 50), 1200)]), "IFC4");
    t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${space},(#${skin})`);
    const part = readIfcSource(t.text(), opts).products.find((p) => p.entity === "IfcBuildingElementPart")!;
    expect(part.partOf).toBeUndefined();
    expect(part.physical).toBe(true);
  });

  it("control cases: standalone part, named part, unnamed whole, conflicting parents, cycle, and duplicate whole GlobalId", () => {
    // 1. Standalone IfcBuildingElementPart with no whole: no partOf, plain reason when unconvertible.
    const standalone = IfcText.start();
    standalone.storey("Level 1", 0);
    addPart(standalone, "", [0, 0, 0], standalone.body([closedPyramidBrep(standalone)], "Body", "Brep"), "IFC4");
    const standaloneSource = readIfcSource(standalone.text(), opts);
    expect(standaloneSource.products[0]?.partOf).toBeUndefined();
    const standalonePlan = importIfc(standalone.text(), { ...opts, meshFiles: false });
    expect(standalonePlan.report.classes.find((c) => c.classId === "gen.generic_model")?.linked).toEqual([
      { count: 1, reason: "the importer could not verify a matching box, upright prism or cylinder" },
    ]);

    // 2. Named IfcBuildingElementPart keeps its own name rather than its whole's name.
    const named = IfcText.start();
    named.storey("Level 1", 0);
    const cov = named.product("Level 1", "IFCCOVERING", "afdekker", [0, 0, 0], null, "$");
    const cap = addPart(named, "Zinc cap", [0, 0, 0], named.body([named.extrude(named.rect(1000, 300), 20)]), "IFC4");
    named.add("IFCRELAGGREGATES", `${named.guid()},$,$,$,#${cov},(#${cap})`);
    const namedPlan = importIfc(named.text(), opts);
    expect(ofKind(namedPlan.records, "part_type")[0]?.definition.typeName).toBe("Zinc cap");

    // 3. Unnamed whole uses plain article ("a covering", "an element assembly").
    const unnamedWhole = IfcText.start();
    unnamedWhole.storey("Level 1", 0);
    const bareCov = unnamedWhole.product("Level 1", "IFCCOVERING", "", [0, 0, 0], null, "$");
    const bareAsm = unnamedWhole.product("Level 1", "IFCELEMENTASSEMBLY", "", [2000, 0, 0], null, ".NOTDEFINED.");
    const p1 = addPart(unnamedWhole, "", [0, 0, 0], unnamedWhole.body([closedPyramidBrep(unnamedWhole)], "Body", "Brep"), "IFC4");
    const p2 = addPart(unnamedWhole, "", [2000, 0, 0], unnamedWhole.body([closedPyramidBrep(unnamedWhole)], "Body", "Brep"), "IFC4");
    unnamedWhole.add("IFCRELAGGREGATES", `${unnamedWhole.guid()},$,$,$,#${bareCov},(#${p1})`);
    unnamedWhole.add("IFCRELAGGREGATES", `${unnamedWhole.guid()},$,$,$,#${bareAsm},(#${p2})`);
    const unnamedPlan = importIfc(unnamedWhole.text(), { ...opts, meshFiles: false });
    expect(unnamedPlan.report.classes.find((c) => c.classId === "gen.generic_model")?.linked).toEqual(expect.arrayContaining([
      { count: 1, reason: "it is part of a covering; the importer could not verify a matching box, upright prism or cylinder" },
      { count: 1, reason: "it is part of an element assembly; the importer could not verify a matching box, upright prism or cylinder" },
    ]));

    // 4. Conflicting parents (two IfcRelAggregates) & cycle: partOf is undefined regardless of STEP order.
    for (const reversed of [false, true]) {
      const conflict = IfcText.start();
      conflict.storey("Level 1", 0);
      const a = conflict.product("Level 1", "IFCCOVERING", "First", [0, 0, 0], null, "$");
      const b = conflict.product("Level 1", "IFCCOVERING", "Second", [0, 0, 0], null, "$");
      const skin = addPart(conflict, "", [0, 0, 0], conflict.body([closedPyramidBrep(conflict)], "Body", "Brep"), "IFC4");
      for (const owner of reversed ? [b, a] : [a, b]) {
        conflict.add("IFCRELAGGREGATES", `${conflict.guid()},$,$,$,#${owner},(#${skin})`);
      }
      expect(readIfcSource(conflict.text(), opts).products[0]?.partOf).toBeUndefined();
    }

    const cyclic = IfcText.start();
    cyclic.storey("Level 1", 0);
    const asm = cyclic.product("Level 1", "IFCELEMENTASSEMBLY", "Loop", [0, 0, 0], null, ".NOTDEFINED.");
    const part = addPart(cyclic, "", [0, 0, 0], cyclic.body([closedPyramidBrep(cyclic)], "Body", "Brep"), "IFC4");
    cyclic.add("IFCRELAGGREGATES", `${cyclic.guid()},$,$,$,#${asm},(#${part})`);
    cyclic.add("IFCRELAGGREGATES", `${cyclic.guid()},$,$,$,#${part},(#${asm})`);
    expect(readIfcSource(cyclic.text(), opts).products.find((p) => p.entity === "IfcBuildingElementPart")?.partOf).toBeUndefined();

    // 5. Duplicate whole GlobalId: refuses attribution to either whole.
    const dup = IfcText.start();
    dup.storey("Level 1", 0);
    const c1 = dup.product("Level 1", "IFCCOVERING", "Covering A", [0, 0, 0], null, "$");
    dup.product("Level 1", "IFCCOVERING", "Covering B", [5000, 0, 0], null, "$");
    const s = addPart(dup, "", [0, 0, 0], dup.body([closedPyramidBrep(dup)], "Body", "Brep"), "IFC4");
    dup.add("IFCRELAGGREGATES", `${dup.guid()},$,$,$,#${c1},(#${s})`);
    const raw = dup.text();
    const guids = [...raw.matchAll(/IFCCOVERING\('([^']+)'/g)].map((m) => m[1] as string);
    expect(guids).toHaveLength(2);
    const collided = raw.replace(`IFCCOVERING('${guids[1]}'`, `IFCCOVERING('${guids[0]}'`);
    expect(readIfcSource(collided, opts).products.find((p) => p.entity === "IfcBuildingElementPart")?.partOf).toBeUndefined();
    expect(activeClassRegistry().getClass("gen.generic_model")).toBeDefined();
  });
});
