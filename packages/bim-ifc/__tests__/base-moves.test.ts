/**
 * @jest-environment node
 *
 * `moveInFile`: move objects inside an IFC file by GlobalId, by their placements alone, and refuse what the file's own
 * relations make unclear. Every file here is made up. `base-export.test.ts` covers it from a model.
 */
import { moveInFile, type BaseMove } from "../src/base-moves";
import { linesOf, names, scene, went } from "./base-fixtures";

describe("what the file says about holes, parts and placements (moves given by GlobalId)", () => {
  const by = (x: number, y = 0): BaseMove => ({ by: { x, y, z: 0 }, turnDeg: 0, about: { x: 0, y: 0 } });
  /** Every object is in the model unless named in `linked`. */
  function moveFile(text: string, moves: Record<string, BaseMove>, linked: readonly string[] = []) {
    const ids = names(text);
    const inModel = new Set([...ids].filter(([name]) => !linked.includes(name) && name !== "Opening").map(([, id]) => id));
    return moveInFile(text, new Map(Object.entries(moves).map(([name, m]) => [ids.get(name)!, m])), inModel, undefined);
  }
  const single = (edit: Parameters<typeof scene>[1] = () => undefined) => scene("mm", (t, k, ids) => {
    const lines = (t as unknown as { lines: string[] }).lines;
    lines[ids.door! - 1] = lines[ids.door! - 1]!.replace("'Door'", "'Door 1'");
    edit(t, k, ids);
  });

  it.each(["0.", "-0.3048", "1.E308"])("refuses a unit named FOOT with a conversion of %s", (factor) => {
    const text = scene("ft").replace("IFCLENGTHMEASURE(0.3048)", "IFCLENGTHMEASURE(" + factor + ")");
    expect(() => moveFile(text, { Table: by(1000) })).toThrow(/length unit/i);
  });

  it("refuses a conversion measured in the wrong dimension", () => {
    const text = scene("ft").replace("IFCLENGTHMEASURE(0.3048)", "IFCMASSMEASURE(0.3048)");
    expect(() => moveFile(text, { Table: by(1000) })).toThrow(/length unit/i);
  });

  it("a wall that moved and a door in it that didn't", () => {
    expect(() => moveFile(single(), { "Wall A": by(100) })).toThrow("a door or window in its hole didn't");
  });

  it("two doors in one hole that moved differently", () => {
    const text = single((t, _k, ids) => {
      const hole = [...(t as unknown as { lines: string[] }).lines.join("\n").matchAll(/IFCRELFILLSELEMENT\([^#]*#(\d+)/g)][0]![1]!;
      t.add("IFCRELFILLSELEMENT", `${t.guid()},$,$,$,#${hole},#${ids.table}`);
    });
    expect(() => moveFile(text, { "Door 1": by(100) })).toThrow("share one hole");
    expect(Object.keys(went(text, moveFile(text, { "Door 1": by(100), Table: by(100) }).text)).sort()).toEqual(["Door 1", "Opening", "Table"]);
  });

  function shared(kind: "opening" | "port", reverse: boolean) {
    return single((t, _k, ids) => {
      const placement = t.place(null, t.axis3([3500, 2700, 800]));
      const child = kind === "opening"
        ? t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Shared',$,$,#${placement},$,$,.OPENING.`)
        : t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Shared',$,$,#${placement},$,.SINK.,.DUCT.,.SUPPLYAIR.`);
      const owners = [ids.table!, ids.diffuser!];
      for (const owner of reverse ? owners.reverse() : owners) {
        if (kind === "opening") t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${owner},#${child}`);
        else if (owner === ids.table) t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${child},#${owner}`);
        else t.add("IFCRELNESTS", `${t.guid()},$,$,$,#${owner},(#${child})`);
      }
    });
  }

  describe.each(["opening", "port"] as const)("a shared %s", (kind) => {
    it.each([false, true])("refuses incompatible owner transforms, including a stationary owner (reversed: %s)", (reverse) => {
      const text = shared(kind, reverse);
      const move = (moves: Record<string, BaseMove>) => moveFile(text, moves, ["Shared"]);
      expect(() => move({ Table: by(300) })).toThrow(/owners/);
      expect(() => move({ Diffuser: by(300) })).toThrow(/owners/);
      expect(() => move({ Table: by(300), Diffuser: by(100) })).toThrow(/owners/);
      expect(() => move({ Table: by(300), Diffuser: { ...by(300), turnDeg: 20 } })).toThrow(/owners/);
    });

    it.each([false, true])("applies one agreed move and preserves unmoved bytes (reversed: %s)", (reverse) => {
      const text = shared(kind, reverse);
      expect(moveFile(text, {}, ["Shared"])).toMatchObject({ text, changedRecords: 0, addedRecords: 0 });
      const after = moveFile(text, { Table: by(300, -40), Diffuser: by(300, -40) }, ["Shared"]).text;
      expect(went(text, after)).toEqual({ Table: [300, -40, 0, 0, 0], Diffuser: [300, -40, 0, 0, 0], Shared: [300, -40, 0, 0, 0] });
      for (const line of linesOf(text).filter(l => l.includes("'Shared'") || l.includes("'Wall B'") || l.includes("IFCREL"))) expect(after).toContain(line);
    });
  });

  it("resolves a dependent's owner before comparing its other owner, regardless of relation order", () => {
    const text = single((t, _k, ids) => {
      const hole = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Cut',$,$,#${t.place(null, t.axis3([100, 0, 0]))},$,$,.OPENING.`);
      const port = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Port',$,$,#${t.place(null, t.axis3([110, 0, 0]))},$,.SINK.,.DUCT.,.SUPPLYAIR.`);
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${hole},(#${port})`);
      t.add("IFCRELNESTS", `${t.guid()},$,$,$,#${ids.diffuser},(#${port})`);
      t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${ids.table},#${hole}`);
    });
    const linked = ["Cut", "Port"];
    expect(() => moveFile(text, { Table: by(100) }, linked)).toThrow(/owners/);
    const after = moveFile(text, { Table: by(100), Diffuser: by(100) }, linked);
    expect(Object.keys(went(text, after.text)).sort()).toEqual(["Cut", "Diffuser", "Port", "Table"]);
  });

  it("a part moved out of a whole that has a hole of its own, and one that has none", () => {
    const part = (hole: boolean) => single((t, _k, ids) => {
      t.add("IFCRELAGGREGATES", `${t.guid()},$,$,$,#${ids.front},(#${ids.table})`);
      if (!hole) return;
      const place = t.place(null, t.axis3([0, 0, 0]));
      t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${ids.front},#${t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Cut',$,$,#${place},$,$,.OPENING.`)}`);
    });
    expect(() => moveFile(part(true), { Table: by(100) })).toThrow("can't be moved apart");
    expect(Object.keys(went(part(false), moveFile(part(false), { Table: by(100) }).text))).toEqual(["Table"]);
  });

  it("two objects with one GlobalId", () => {
    const text = single();
    const [table, front] = [names(text).get("Table")!, names(text).get("Storefront")!];
    expect(() => moveFile(text.replace(front, table), { Table: by(100) })).toThrow("can't be told apart");
  });

  it("an object with no placement, on a grid, or in a loop of placements", () => {
    const text = single();
    const line = linesOf(text).find((l) => l.includes("'Table'"))!;
    const place = /'Table',\$,\$,#(\d+)/.exec(line)![1]!;
    expect(() => moveFile(text.replace(line, line.replace(`#${place}`, "$")), { Table: by(100) })).toThrow("isn't written in a way");
    const own = linesOf(text).find((l) => l.startsWith(`#${place}=`))!;
    expect(() => moveFile(text.replace(own, `#${place}=IFCGRIDPLACEMENT(#1,$);`), { Table: by(100) })).toThrow("isn't written in a way");
    expect(() => moveFile(text.replace(own, own.replace(/\(#\d+/, `(#${place}`)), { Table: by(100) })).toThrow("isn't written in a way");
  });

  it("an object placed along an alignment stops; one with its own place under such a placement moves", () => {
    const text = single();
    const line = linesOf(text).find((l) => l.includes("'Table'"))!;
    const place = /'Table',\$,\$,#(\d+)/.exec(line)![1]!;
    const own = linesOf(text).find((l) => l.startsWith(`#${place}=`))!;
    const axes = /#(\d+)\);$/.exec(own)![1]!;
    // Where the file says the point along the alignment is: the reader takes that over working it out.
    const along = `IFCLINEARPLACEMENT($,#99998,#${axes});`;
    expect(() => moveFile(text.replace(own, `#${place}=${along}`), { Table: by(100) })).toThrow("isn't written in a way");
    const under = text.replace(own, `#99999=${along}\n#${place}=IFCLOCALPLACEMENT(#99999,#${axes});`);
    expect(went(under, moveFile(under, { Table: by(100, -40) }).text)).toEqual({ Table: [100, -40, 0, 0, 0] });
  });

  it("something placed on a moved object by a point that isn't there, or flat", () => {
    for (const axis of ["IFCAXIS2PLACEMENT3D(#99999,$,$)", "IFCAXIS2PLACEMENT2D(#1,$)"]) {
      const text = single((t, _k, ids) => {
        const at = Number([...((t as unknown as { lines: string[] }).lines[ids.table! - 1] ?? "").matchAll(/#(\d+)/g)][1]![1]);
        const [entity, args] = axis.split(/\(|\)$/) as [string, string];
        t.add("IFCCURTAINWALL", `${t.guid()},$,'Lamp',$,$,#${t.place(at, t.add(entity, args.replace("#1,", `#${t.pt(1, 1)},`)))},$,$,.NOTDEFINED.`);
      });
      expect(() => moveFile(text, { Table: by(100) })).toThrow("isn't written in a way");
    }
  });

  it.each([[0.0000012, 0, 1], [0.3, -0.2, 0.9]])("on a placement that leans (%p, %p, %p): moved and turned about plumb, to the thousandth", (...up) => {
    const text = single((t) => {
      const under = t.place(null, t.add("IFCAXIS2PLACEMENT3D", `#${t.pt(100, 200, 300)},#${t.add("IFCDIRECTION", `(${up.map((v) => (Number.isInteger(v) ? `${v}.` : String(v))).join(",")})`)},#${t.add("IFCDIRECTION", "(0.8,0.6,0.)")}`));
      t.add("IFCCURTAINWALL", `${t.guid()},$,'Lamp',$,$,#${t.place(under, t.axis3([1300, 0, 50]))},$,$,.NOTDEFINED.`);
    });
    expect(went(text, moveFile(text, { Lamp: by(1234.5, -0.25) }).text)).toEqual({ Lamp: [1234.5, -0.25, 0, 0, 0] });
    // Turned, the export checks every object's axes itself before it answers.
    expect(Object.keys(went(text, moveFile(text, { Lamp: { ...by(10), turnDeg: 37 } }).text))).toEqual(["Lamp"]);
  });

  it("counts the wall connections and room boundaries that name a moved object", () => {
    const text = single((t, _k, ids) => void t.add("IFCRELCONNECTSPATHELEMENTS", `${t.guid()},$,$,$,$,#${ids.a},#${ids.b},(),(),.ATSTART.,.ATEND.`));
    expect(moveFile(text, { "Wall B": by(100) }).staleRelations).toBe(1);
    expect(moveFile(text, { Table: by(100) }).staleRelations).toBe(0);
  });

  it("new records in a file with CRLF line ends get them too", () => {
    const text = single().replace(/\n/g, "\r\n");
    const after = moveFile(text, { Table: { ...by(100), turnDeg: 30 } });
    expect(after.addedRecords).toBe(2);
    expect(after.text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });
});

describe("comments inside the records a move changes", () => {
  const by = (turnDeg: number): BaseMove => ({ by: { x: 1000, y: 0, z: 0 }, turnDeg, about: { x: 4000, y: 2000 } });
  const plain = scene();
  const moveTable = (text: string, turnDeg = 0) => moveInFile(text, new Map([[names(text).get("Table") ?? "", by(turnDeg)]]), new Set(names(text).values()), undefined).text;
  const point = "IFCCARTESIANPOINT((4000.,2000.,0.))";
  it.each([
    ["after the number", "IFCCARTESIANPOINT((4000./*x*/,2000.,0.))"],
    ["before the number", "IFCCARTESIANPOINT((/* 1,2 */ 4000.,2000.,0.))"],
    ["with a bracket and a quote", "IFCCARTESIANPOINT((4000./* ')( */,2000./*y*/,0.))"],
    ["before the list", "IFCCARTESIANPOINT(/*here*/(4000.,2000.,0.))"],
  ])("%s: moved as without it", (_name, written) => {
    expect(plain.split(point)).toHaveLength(2);
    const text = plain.replace(point, written);
    for (const turn of [0, 30]) {
      const after = moveTable(text, turn);
      expect(went(text, after)).toEqual(went(plain, moveTable(plain, turn)));
      expect(after).toContain("2000.");
    }
    // What didn't change in the record keeps its comments.
    if (written.includes("/*y*/")) expect(moveTable(text)).toContain("2000./*y*/");
  });

  it("beside the references of the placement", () => {
    const id = Number(/#(\d+)=IFCCARTESIANPOINT\(\(4000\.,2000\.,0\.\)\)/.exec(plain)?.[1]);
    const text = plain.replace(`IFCAXIS2PLACEMENT3D(#${id},`, `IFCAXIS2PLACEMENT3D(/*at*/#${id}/*!*/,`);
    expect(text).not.toBe(plain);
    for (const turn of [0, 30]) expect(went(text, moveTable(text, turn))).toEqual(went(plain, moveTable(plain, turn)));
  });
});
