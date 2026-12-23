/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { commandSchema, executeCommand, landImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { importIfc, readIfcSource } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

/**
 * A file can place its whole site above or below zero, so its floors come in at other heights than the `Elevation`
 * it states for them. They keep the placed heights, and the report says how far off they are and how to read the
 * stated ones. Synthetic STEP only.
 */

beforeAll(() => installFirstPartyAddOns());

interface Floor { readonly name: string; readonly at: number; /** The `Elevation` token as written; default: `at`. */ readonly stated?: string }
interface FileOptions { readonly site?: number; readonly units?: "mm" | "ft"; readonly wallLength?: number; readonly schema?: string; /** Ids no other file here has, as another tool's file would. */ readonly ownIds?: boolean }

const num = (n: number): string => (Number.isInteger(n) ? `${n}.` : String(n));
const FLOORS: readonly Floor[] = [{ name: "Lower", at: -3500 }, { name: "Entry", at: 0 }, { name: "Upper", at: 3600 }];

/** A file whose storeys sit on a site placed at `site`, one wall on each. */
function file(floors: readonly Floor[], { site = 0, units = "mm", wallLength = 5000, schema, ownIds = false }: FileOptions = {}): string {
  const f = IfcText.start(units);
  if (ownIds) for (let i = 0; i < 100; i++) f.guid();
  const sitePlace = f.place(null, f.axis3([0, 0, site]));
  floors.forEach((floor, i) => {
    const p = f.place(sitePlace, f.axis3([0, 0, floor.at]));
    const s = f.add("IFCBUILDINGSTOREY", `${f.guid()},$,'${floor.name}',$,$,#${p},$,$,.ELEMENT.,${floor.stated ?? num(floor.at)}`);
    f.storeyPlacements.set(floor.name, p);
    f.storeys.set(floor.name, s);
    f.add("IFCRELAGGREGATES", `${f.guid()},$,$,$,#${f.project},(#${s})`);
    f.wall(floor.name, `W${i}`, [0, i * wallLength], wallLength, wallLength / 25, wallLength / 2);
  });
  return schema ? f.text().replace("FILE_SCHEMA(('IFC4'))", `FILE_SCHEMA(('${schema}'))`) : f.text();
}

const metric = (m: ModelState = hostModel()): ModelState => ({ ...m, settings: { ...m.settings, unitSystem: "metric" } });
type Moved = { readonly dz: number; readonly rotationDeg?: number; readonly dx?: number };

function plan(text: string, model: ModelState = metric(), moved?: Moved, sourceKey = "v1") {
  const placement = moved ? { dx: moved.dx ?? 0, dy: 0, dz: moved.dz, rotationDeg: moved.rotationDeg ?? 0 } : undefined;
  return importIfc(text, { model, referenceId: "ref", sourceKey, sourceId: sourceKey, label: "Heights", disciplines: ["architecture"], ...(placement ? { placement } : {}) });
}
const isFloorNote = (n: string) => /^This file places (its|the) floors?/.test(n);
const floorNotes = (p: ReturnType<typeof plan>) => p.report.notes.filter(isFloorNote);
const levelsOf = (records: ReturnType<typeof plan>["records"]) => records.flatMap((r) => (r.kind === "level" ? [[r.name, r.elevationMm]] : []));

const MOVE = "This file places its floors 29 m below the heights it states for them. They came in lined up with the linked model. "
  + "To read the stated heights instead, leave this import unmerged, move the linked model up 29 m, and import it again from Main. ";
const OTHERS = "If you move it, move any other linked model of the same site that lines up with it now by the same amount.";
const BELOW = `${MOVE}${OTHERS}`;
/** The same, in a model that already has something in it, drawn or imported. */
const BELOW_WITH_CONTENT = `${MOVE}What is already in this model stays where it is. If it lines up with this file now, leave the linked model where it is, `
  + `or the two will end up 29 m apart. ${OTHERS}`;

describe("a file whose floors are all one distance from the heights it states", () => {
  it("says how far below, and to move the linked model up", () => {
    const p = plan(file(FLOORS, { site: -29_000 }));
    expect(floorNotes(p)).toEqual([BELOW]);
    expect(levelsOf(p.records)).toEqual([["Lower", -32_500], ["Entry", -29_000], ["Upper", -25_400]]);
  });

  it("says how far above, and to move the linked model down", () => {
    const [note] = floorNotes(plan(file(FLOORS, { site: 12_500 })));
    expect(note).toContain("places its floors 12.5 m above the heights it states");
    expect(note).toContain("move the linked model down 12.5 m,");
  });

  it("gives feet and inches in an imperial project, with the metres a linked model's position is typed in", () => {
    const [note] = floorNotes(plan(file(FLOORS, { site: -29_000 }), hostModel()));
    expect(note).toContain("places its floors 95'-1 3/4\" below the heights it states");
    expect(note).toContain("move the linked model up 95'-1 3/4\" (29 m),");
  });

  it("writes a long distance so it can be typed as shown", () => {
    expect(floorNotes(plan(file(FLOORS, { site: 1_234_500 })))[0]).toContain("down 1234.5 m,");
  });

  it("reads the stated heights in the file's own unit", () => {
    const feet = [{ name: "Lower", at: -10 }, { name: "Entry", at: 0 }, { name: "Upper", at: 12 }];
    expect(floorNotes(plan(file(feet, { site: -100, units: "ft", wallLength: 16 })))[0]).toContain("places its floors 30.48 m below");
    expect(floorNotes(plan(file(feet, { units: "ft", wallLength: 16 })))).toEqual([]);
  });

  it("reads them from an IFC2X3 file too", () => {
    expect(floorNotes(plan(file(FLOORS, { site: -29_000, schema: "IFC2X3" })))).toEqual([BELOW]);
  });

  it("comes ahead of every other note, since the report opens with only the first few", () => {
    const model = metric();
    const named = file([{ name: "Lower", at: -3500 }, { name: "Entry", at: 0 }], { site: -29_000 });
    const other = landImport(model, plan(file([{ name: "Lower", at: 100 }, { name: "Entry", at: 200 }]), model, undefined, "v0").records).model;
    const notes = plan(named, other).report.notes;
    expect(notes.length).toBeGreaterThan(1);
    expect(notes.findIndex(isFloorNote)).toBe(0);
  });

  it("changes nothing else the import makes", () => {
    const stated = plan(file(FLOORS, { site: -29_000 }));
    const silent = plan(file(FLOORS.map((f) => ({ ...f, stated: "$" })), { site: -29_000 }));
    expect(stated.records).toEqual(silent.records);
    expect(silent.report).toEqual({ ...stated.report, notes: stated.report.notes.filter((n) => !isFloorNote(n)) });
  });
});

describe("when only some of it can be compared", () => {
  it("leaves out a storey with no height, or something that isn't one", () => {
    for (const stated of ["$", "'3600'", ".T.", "1.E400"]) {
      const [note] = floorNotes(plan(file([{ name: "Lower", at: -3500 }, { name: "Entry", at: 0 }, { name: "Upper", at: 3600, stated }], { site: -29_000 })));
      expect(note).toContain("This file places the floors it states heights for 29 m below those heights.");
    }
  });

  it("says nothing when only one of several storeys states a height", () => {
    expect(floorNotes(plan(file([{ name: "Lower", at: 0, stated: "$" }, { name: "Upper", at: 3600, stated: "0." }])))).toEqual([]);
    expect(floorNotes(plan(file([{ name: "Lower", at: 0, stated: "$" }, { name: "Upper", at: 3600 }], { site: -29_000 })))).toEqual([]);
  });

  it("says nothing when nothing converts", () => {
    const text = file(FLOORS, { site: -29_000 });
    const storeysOnly = plan(text.replace(/^#\d+\s*=\s*IFCRELCONTAINEDINSPATIALSTRUCTURE.*$\n?|^#\d+\s*=\s*IFCWALL.*$\n?/gm, ""));
    expect(storeysOnly.report.converted).toBe(0);
    expect(floorNotes(storeysOnly)).toEqual([]);
    const model = metric();
    const again = plan(text, landImport(model, plan(text, model).records).model);
    expect(again.report.converted).toBe(0);
    expect(floorNotes(again)).toEqual([]);
  });

  it("says nothing when no storey states a height", () => {
    expect(floorNotes(plan(file(FLOORS.map((f) => ({ ...f, stated: "$" })), { site: -29_000 })))).toEqual([]);
  });

  it("says nothing when storeys are off by different distances", () => {
    expect(floorNotes(plan(file([{ name: "Lower", at: 0 }, { name: "Upper", at: 3600, stated: "3000." }], { site: -29_000 })))).toEqual([]);
    // Every storey left at 0 is a height nobody filled in, not a site offset.
    expect(floorNotes(plan(file(FLOORS.map((f) => ({ ...f, stated: "0." })), { site: -29_000 })))).toEqual([]);
  });

  it("takes heights rounded to the centimetre as the same offset, and no more than that", () => {
    const rounded = (off: number) => floorNotes(plan(file([{ name: "Lower", at: 0 }, { name: "Upper", at: 3600, stated: num(3600 + off) }], { site: -29_000 })));
    expect(rounded(10)).toHaveLength(1);
    expect(rounded(-10)).toHaveLength(1);
    expect(rounded(11)).toEqual([]);
  });

  it("says nothing about an offset within that rounding", () => {
    expect(floorNotes(plan(file(FLOORS, { site: 0 })))).toEqual([]);
    expect(floorNotes(plan(file(FLOORS, { site: 10 })))).toEqual([]);
    expect(floorNotes(plan(file(FLOORS, { site: -11 })))[0]).toContain("0.011 m below");
  });

  it("speaks of one floor when the file has one", () => {
    const [note] = floorNotes(plan(file([{ name: "Entry", at: 0 }], { site: -29_000 })));
    expect(note).toContain("This file places its floor 29 m below the height it states for it. It came in lined up with the linked model.");
    expect(note).toContain("To read the stated height instead,");
  });

  it("doesn't compare a storey whose placement can't be read", () => {
    const text = file([{ name: "Entry", at: 0, stated: "29000." }]).replace(/(IFCBUILDINGSTOREY\('[^']*',\$,'Entry',\$,\$),#\d+/, "$1,$$");
    expect(text).toContain("'Entry',$,$,$,$,$,.ELEMENT.");
    const source = readIfcSource(text, { sourceId: "v1", label: "Heights", disciplines: ["architecture"] });
    expect(source.storeys[0]).not.toHaveProperty("stated");
    expect(floorNotes(plan(text))).toEqual([]);
  });
});

describe("when the linked model has been moved", () => {
  const text = file(FLOORS, { site: -29_000 });

  it("says nothing once it is moved as the note says, and the levels read the stated heights", () => {
    const p = plan(text, metric(), { dz: 29_000 });
    expect(floorNotes(p)).toEqual([]);
    const landed = landImport(metric(), p.records).model;
    const heights = Object.values(landed.elements).flatMap((e) => (e.kind === "level" ? [e.elevationMm] : []));
    expect(heights).toEqual(expect.arrayContaining([-3500, 0, 3600]));
    expect(heights).not.toContain(-29_000);
  });

  it("gives what is left to move, up or down", () => {
    const part = floorNotes(plan(text, metric(), { dz: 10_000 }))[0];
    expect(part).toContain("places its floors 29 m below the heights it states");
    expect(part).toContain("The linked model has been moved, and what came in is lined up with it, 19 m below the stated heights.");
    expect(part).toContain("move the linked model up 19 m,");
    const past = floorNotes(plan(text, metric(), { dz: 30_000 }))[0];
    expect(past).toContain("lined up with it, 1 m above the stated heights.");
    expect(past).toContain("move the linked model down 1 m,");
  });

  it("isn't put off by a turn or a move sideways", () => {
    expect(floorNotes(plan(text, metric(), { dz: 0, dx: 5000, rotationDeg: 30 }))).toEqual([BELOW]);
    expect(floorNotes(plan(text, metric(), { dz: 29_000, dx: 5000, rotationDeg: 30 }))).toEqual([]);
  });

  it("says nothing when the file agrees with itself and only the person moved it", () => {
    expect(floorNotes(plan(file(FLOORS), metric(), { dz: 5000 }))).toEqual([]);
  });
});

describe("when the project already has levels for these floors", () => {
  const text = file(FLOORS, { site: -29_000 });
  const STAY = "This model already has levels for these floors at other heights. They stay where they are, so moving the linked model won't make them read the stated heights.";

  it("doesn't suggest a move that wouldn't help: the levels an earlier import made stay put", () => {
    const merged = landImport(metric(), plan(text).records).model;
    const again = plan(text, merged, undefined, "v2");
    expect(floorNotes(again)[0]).toContain(STAY);
    expect(floorNotes(again)[0]).not.toContain("import it again");
    // Why: after the move the same levels are matched, at the same heights.
    expect(levelsOf(plan(text, merged, { dz: 29_000 }, "v3").records)).toEqual([]);
  });

  it("does suggest it when those levels are at the stated heights already", () => {
    const right = landImport(metric(), plan(text, metric(), { dz: 29_000 }).records).model;
    const names = Object.values(right.elements).flatMap((e) => (e.kind === "level" ? [e.name] : []));
    expect(names).toEqual(expect.arrayContaining(["Lower", "Upper"]));
    expect(floorNotes(plan(text, right, undefined, "v2"))).toEqual([BELOW_WITH_CONTENT]);
  });

  describe("because another file of the site is merged, matched by height only", () => {
    const frame = (floors: readonly Floor[]) => file(floors, { site: -29_000, ownIds: true });
    const merged = () => landImport(metric(), plan(text, metric(), undefined, "v0").records).model;

    it("doesn't suggest a move that would take this file away from that one", () => {
      const p = plan(frame([{ name: "Frame bottom", at: -3500 }, { name: "Frame top", at: 3600 }]), merged());
      expect(levelsOf(p.records)).toEqual([]);
      expect(floorNotes(p)[0]).toContain(STAY);
      expect(floorNotes(p)[0]).not.toContain("import it again");
    });

    it("nor when only some storeys match, with or without a stated height", () => {
      for (const stated of ["-3500.", "$"]) {
        const p = plan(frame([{ name: "Frame bottom", at: -3500, stated }, { name: "Frame mid", at: 1500 }, { name: "Frame top", at: 5500 }]), merged());
        expect(levelsOf(p.records).map(([n]) => n)).toEqual(["Frame mid", "Frame top"]);
        expect(floorNotes(p)[0]).toContain("already has levels for some of these floors at other heights.");
        expect(floorNotes(p)[0]).not.toContain("import it again");
      }
    });

    it("checks a rounded move against the actual landing heights of the other file", () => {
      const other = file([{ name: "Lower", at: -29_000 }, { name: "Upper", at: 3550 }]);
      const empty = metric(hostModel([]));
      const prior = landImport(empty, plan(other, empty, undefined, "v0").records).model;
      const incoming = frame([{ name: "Frame 1", at: 0 }, { name: "Frame 2", at: 3610, stated: "3600." }]);
      // The frame now shares the lower level. Shifting 28,995 mm places the upper floor at
      // 3,605 mm, 55 mm from the other file's level. The stated 3,600 would be just in range.
      const now = plan(incoming, prior);
      expect(levelsOf(now.records)).toEqual([["Frame 2", -25_390]]);
      expect(levelsOf(plan(incoming, prior, { dz: 28_995 }).records)).toEqual([["Frame 1", -5], ["Frame 2", 3605]]);
      expect(floorNotes(now)[0]).toContain("won't make them read the stated heights");
    });

    it("suggests the move when it brings more floors onto that file's levels than are on them now", () => {
      // The architecture is where it states; the frame's lowest floor is put at zero, on the wrong level.
      const right = landImport(metric(), plan(file([{ name: "Lower", at: -3000 }, { name: "Entry", at: 0 }, { name: "Upper", at: 3000 }]), metric(), undefined, "v0").records).model;
      const low = file([{ name: "Frame 1", at: -3000 }, { name: "Frame 2", at: 0 }, { name: "Frame 3", at: 3000 }], { site: 3000, ownIds: true });
      const [note] = floorNotes(plan(low, right));
      expect(note).toContain("move the linked model down 3 m, and import it again from Main.");
      expect(note).not.toContain("won't");
      const after = plan(low, right, { dz: -3000 });
      expect(levelsOf(after.records)).toEqual([]);
      expect(after.report.notes).toEqual([]);
    });
  });

  describe("because another file of the site is merged, matched by nothing", () => {
    // Floors 150 mm under the other file's, as a structure's are: more than the height at which levels match.
    const frame = file([{ name: "Frame bottom", at: -3650 }, { name: "Frame top", at: 3450 }], { site: -29_000, ownIds: true });
    const land = (model: ModelState, moved?: Moved) => landImport(model, plan(text, model, moved, "v0").records).model;

    it("says when not to move, whether that file was merged low or at its stated heights", () => {
      for (const moved of [undefined, { dz: 29_000 }]) expect(floorNotes(plan(frame, land(metric(), moved)))).toEqual([BELOW_WITH_CONTENT]);
    });

    it("says it too when that import added no level, only objects", () => {
      const own = metric(hostModel(FLOORS.map((f, i) => ({ id: `L${i}`, name: f.name, elevationMm: f.at }))));
      const model = land(own);
      expect(Object.values(model.elements).filter((e) => e.kind === "level" && e.source)).toEqual([]);
      expect(floorNotes(plan(frame, model))).toEqual([BELOW_WITH_CONTENT]);
    });

    it("gives the distance of the move it suggests, in the project's units", () => {
      const imperial = land(hostModel());
      expect(floorNotes(plan(frame, imperial))[0]).toContain("the two will end up 95'-1 3/4\" apart.");
      expect(floorNotes(plan(frame, land(metric()), { dz: 10_000 }))[0]).toContain("the two will end up 19 m apart.");
    });
  });

  describe("and one is at the stated height, not where the file places the floor", () => {
    const named = file([{ name: "Level 1", at: 0 }, { name: "Upper", at: 3600 }], { site: -29_000 });
    const levelNotes = (p: ReturnType<typeof plan>) => p.report.notes.filter((n) => n.includes("check the level's height"));

    it("doesn't also ask to check that level's height", () => {
      const p = plan(named);
      expect(floorNotes(p)).toEqual([BELOW]);
      expect(levelNotes(p)).toEqual([]);
      expect(plan(named, metric(), { dz: 29_000 }).report.notes).toEqual([]);
    });

    it("keeps the level warning when the shared move leaves a rounding offset", () => {
      const rounded = file([{ name: "Level 1", at: 0 }, { name: "Upper", at: 3610, stated: "3600." }], { site: -29_000 });
      const p = plan(rounded);
      expect(floorNotes(p)[0]).toContain("move the linked model up 28.995 m");
      expect(levelNotes(plan(rounded, metric(), { dz: 28_995 }))).toHaveLength(1);
      expect(levelNotes(p)).toHaveLength(1);
    });

    it("still asks when the floor note doesn't suggest the move, in the project's units", () => {
      const silent = named.replace(/\.ELEMENT\.,[^)]*\)/g, ".ELEMENT.,$)");
      expect(levelNotes(plan(silent))).toEqual([expect.stringMatching(/^Level "Level 1" is at 0 mm here but [-−]29.?000 mm in the file, so everything on it came in 29.?000 mm below the level/)]);
      expect(levelNotes(plan(silent, hostModel()))[0]).toContain("95'-1 3/4\" below the level");
    });
  });

  describe("and what the person drew themselves", () => {
    /** Commands as the editor sends them, on levels at the heights the file places its floors. */
    const drawn = (...commands: readonly Record<string, unknown>[]): ModelState => {
      const start = metric(hostModel(FLOORS.map((f, i) => ({ id: `O${i}`, name: `Own ${i}`, elevationMm: f.at - 29_000 }))));
      return commands.reduce<ModelState>((m, c) => {
        const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(c)));
        if (!r.ok) throw new Error(r.error.message);
        return r.model;
      }, start);
    };
    const wall = { type: "create_element", elementId: "own-wall", kind: "wall", levelId: "O1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } };
    // Its partition names a level, as a wall's does.
    const grid = { id: "own-grid", kind: "grid", version: 0, authoredRev: {}, label: "A", start: { x: 0, y: 0 }, end: { x: 0, y: 9000 }, partition: { level: "Own 1", zone: "*", discipline: "architecture" } };
    const view = { type: "create_view", viewId: "own-view", name: "Own plan", viewType: "floor_plan", props: { level: "Own 1", scale: 50 } };

    it("says when not to move once there are walls of their own", () => {
      const model = drawn(wall);
      const p = plan(text, model);
      expect(levelsOf(p.records)).toEqual([]);
      expect(floorNotes(p)).toEqual([BELOW_WITH_CONTENT]);
      // Why: after the move the file no longer lands on their levels.
      expect(levelsOf(plan(text, model, { dz: 29_000 }).records)).not.toEqual([]);
    });

    it("needn't with levels, grids and views only, or in an empty project", () => {
      const viewed = drawn(view);
      const model = { ...viewed, elements: { ...viewed.elements, [grid.id]: grid } } as ModelState;
      expect(Object.values(model.elements).map((e) => e.kind)).toEqual(expect.arrayContaining(["level", "grid", "view"]));
      expect(floorNotes(plan(text, model))).toEqual([BELOW]);
      expect(floorNotes(plan(text, { ...metric(), elements: {} }))).toEqual([BELOW]);
    });
  });

  it("leaves out another linked model that was moved already, whose import isn't merged", () => {
    // The project doesn't hold that import, and the plan isn't told of other links: the sentence has to be true by itself.
    const [note] = floorNotes(plan(text, metric()));
    expect(note).toMatch(/ If you move it, move any other linked model of the same site that lines up with it now by the same amount\.$/);
  });

  it("says when it is only some of them", () => {
    const one = landImport(metric(), plan(file([{ name: "Upper", at: 9000 }]), metric(), undefined, "v0").records).model;
    expect(floorNotes(plan(text, one))[0]).toContain("already has levels for some of these floors at other heights.");
  });

  it("still suggests it when a level only happened to be at a placed height, since the move leaves that level behind", () => {
    const near = landImport(metric(), plan(file([{ name: "Quay", at: -29_000 }]), metric(), undefined, "v0").records).model;
    const elements = Object.fromEntries(Object.entries(near.elements).map(([id, e]) => [id, e.kind === "level" ? { ...e, source: undefined } : e]));
    const model = { ...near, elements } as ModelState;
    const p = plan(text, model);
    expect(levelsOf(p.records).map(([n]) => n)).toEqual(["Lower", "Upper"]);
    expect(floorNotes(p)).toEqual([BELOW_WITH_CONTENT]);
    expect(levelsOf(plan(text, model, { dz: 29_000 }).records).map(([, z]) => z)).toEqual(expect.arrayContaining([-3500, 3600]));
  });
});
