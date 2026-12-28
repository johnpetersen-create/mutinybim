/**
 * @jest-environment node
 *
 * A saved 3D view prints a converted element once. The linked model it came
 * from is drawn as grey context, and the linked copy of an element the model
 * now has as its own is left out, by the same rule the live 3D view hides it
 * (`replacedGlobalIds`). When in doubt the copy prints: two of something is a
 * smaller mistake than none.
 *
 * Every case goes through `importIfc`, `landImport` and `buildViewScene`, and
 * compares the picture with one whose linked model never had the element.
 */
import {
  DEFAULT_PHASE_ID, DEFAULT_SETTINGS, MAX_LINKED_CONTEXT_ELEMENTS, asRevision, buildSheetBaseScene, buildViewScene, executeCommand, importSourceOf, landImport, withUpgradePolicy,
  type BimElement, type Command, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { IFC_MESH_PART_IDS } from "../../bim-first-party/src/seed/showcase-ifc-mesh";
import { importIfc } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

installFirstPartyAddOns();

type Box = LinkedSurfaceElement["box"];
const BOXES: Record<string, { ifcClass: string; box: Box }> = {
  "Wall A": { ifcClass: "IFCWALL", box: [0, -100, 0, 6000, 100, 3000] },
  "Floor": { ifcClass: "IFCSLAB", box: [0, 0, -250, 6000, 5000, 0] },
  "Column 1": { ifcClass: "IFCCOLUMN", box: [1800, 2300, 0, 2200, 2700, 3000] },
  "Column 2": { ifcClass: "IFCCOLUMN", box: [4300, 2300, 0, 4700, 2700, 3000] },
};

const TEXT = (() => {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.wall("Level 1", "Wall A", [0, 0], 6000, 200, 3000);
  t.product("Level 1", "IFCSLAB", "Floor", [0, 0, -250], t.body([t.extrude(t.polygon([[0, 0], [6000, 0], [6000, 5000], [0, 5000]]), 250)]), ".FLOOR.");
  t.product("Level 1", "IFCCOLUMN", "Column 1", [2000, 2500, 0], t.body([t.extrude(t.rect(400, 400), 3000)]), ".COLUMN.");
  t.product("Level 1", "IFCCOLUMN", "Column 2", [4500, 2500, 0], t.body([t.extrude(t.rect(400, 400), 3000)]), ".COLUMN.");
  return t.text();
})();

const guidOf = (name: string): string => {
  const found = new RegExp(`\\('([^']+)',\\$,'${name}'`).exec(TEXT)?.[1];
  if (!found) throw new Error(`No ${name} in the file`);
  return found;
};

const linkedElement = (name: string): LinkedSurfaceElement => {
  const at = BOXES[name];
  if (!at) throw new Error(`No box for ${name}`);
  return { globalId: guidOf(name), name, kind: "other", ...at };
};

/** The host's index of the linked file, as `hostedSurfaces` hands it over, without the elements named. */
const link = (without: readonly string[] = [], over: Partial<LinkedSurfaceSource> = {}): LinkedSurfaceSource => ({
  linkId: "link-1", modelId: "link-1", versionId: "v1", versionIds: ["v1"], label: "Made up", discipline: "architecture",
  elements: Object.keys(BOXES).filter((n) => !without.includes(n)).map(linkedElement), ...over,
});

const run = (model: ModelState, command: object): ModelState => {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};

const VIEW: object = { type: "create_3d_view", viewId: "v3", name: "3D", lookFrom: "south_west", cropBox: { center: { x: 3000, y: 2500, z: 1400 }, halfSize: { x: 5000, y: 4500, z: 2400 }, rotationDeg: 0 } };

/** The model with these linked elements converted, and one 3D view. */
function converted(names: readonly string[] = Object.keys(BOXES)): ModelState {
  const plan = importIfc(TEXT, { model: hostModel(), referenceId: "link-1", sourceId: "v1", sourceKey: "k", label: "Made up", disciplines: ["architecture", "structure"] });
  const guids = new Set(names.map(guidOf));
  const records = plan.records.filter((r) => { const from = importSourceOf(r); return !from || guids.has(from.globalId); });
  const landed = landImport(hostModel(), records);
  expect(landed.dropped).toEqual([]);
  return run(landed.model, VIEW);
}

const oursOf = (model: ModelState, name: string): BimElement => {
  const el = Object.values(model.elements).find((e) => importSourceOf(e)?.globalId === guidOf(name));
  if (!el) throw new Error(`${name} did not convert`);
  return el;
};
const withRecord = <T extends { readonly id: string }>(model: ModelState, el: T): ModelState => ({ ...model, elements: { ...model.elements, [el.id]: el as unknown as BimElement } });
const picture = (model: ModelState, ...linked3d: LinkedSurfaceSource[]) => buildViewScene(model, "v3", [], { linked3d }).scene.primitives;
const ALL = Object.keys(BOXES);
/** Only these elements, in a link the model has nothing from. */
const UNRELATED = (names: readonly string[]) => link(ALL.filter((n) => !names.includes(n)), { linkId: "other", modelId: "other", versionId: "o1", versionIds: ["o1"] });
/** A door as wide and as high as the wall it is in. */
const doorFilling = (wall: BimElement) => ({
  id: "door-all", version: 0, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" }, provenance: {},
  kind: "opening", openingType: "door", mark: "D1", hostId: wall.id, offset: 3000, width: 6000, height: 3000, position: { x: 3000, y: 0 },
});

describe("a converted element's linked copy in a printed 3D view", () => {
  const model = converted();

  it("doesn't print while ours is where it was", () => {
    // The fixture proves something: the same copies print when they come from an unrelated link.
    expect(picture(model, link([], { linkId: "other", modelId: "other", versionId: "o1", versionIds: ["o1"] }))).not.toEqual(picture(model));
    expect(picture(model, link())).toEqual(picture(model));
  });

  it("doesn't print at the old place once ours has moved", () => {
    const moved = run(model, { type: "move_elements", ids: [oursOf(model, "Column 1").id], delta: { x: 1200, y: 0 } });
    expect(picture(moved)).not.toEqual(picture(model));
    expect(picture(moved, link())).toEqual(picture(moved));
  });

  it("prints again once ours is deleted, and goes when the delete is undone", () => {
    const deleted = run(model, { type: "delete_elements", ids: [oursOf(model, "Column 1").id] });
    expect(picture(deleted, link())).toEqual(picture(deleted, link(ALL.filter((n) => n !== "Column 1"))));
    expect(picture(deleted, link())).not.toEqual(picture(deleted));
    const undone = withRecord(deleted, oursOf(model, "Column 1"));
    expect(picture(undone, link())).toEqual(picture(undone));
    // A record kept and marked deleted counts as deleted too.
    const marked = withRecord(model, { ...oursOf(model, "Column 1"), deleted: true });
    expect(picture(marked, link())).toEqual(picture(marked, link(ALL.filter((n) => n !== "Column 1"))));
  });

  it("prints for what wasn't converted", () => {
    const part = converted(["Column 1", "Wall A"]);
    expect(picture(part, link())).toEqual(picture(part, link(["Column 1", "Wall A"])));
    expect(picture(part, link())).not.toEqual(picture(part));
  });

  it("prints while a door fills the whole of our wall, and goes once the door does", () => {
    const filled = withRecord(model, doorFilling(oursOf(model, "Wall A")));
    expect(picture(filled)).not.toEqual(picture(model));
    // The same copy from an unrelated link is what must be on paper: comparing with ours alone would miss it.
    expect(picture(filled, link())).toEqual(picture(filled, UNRELATED(["Wall A"])));
    expect(picture(filled, link()).length).toBeGreaterThan(picture(filled).length);
    expect(picture(run(filled, { type: "delete_elements", ids: ["door-all"] }), link())).toEqual(picture(model));
  });

  it("prints while a hole takes the whole of our floor", () => {
    const floor = oursOf(model, "Floor") as BimElement & { outline: readonly { x: number; y: number }[] };
    const holed = withRecord(model, { ...floor, placement: { kind: "area", holes: [floor.outline] } });
    expect(picture(holed)).not.toEqual(picture(model));
    expect(picture(holed, link())).toEqual(picture(holed, UNRELATED(["Floor"])));
    expect(picture(holed, link())).not.toEqual(picture(holed));
  });

  it("prints while the mesh file of ours isn't loaded", () => {
    const showcase = createShowcaseDemoModel("mesh-not-loaded");
    const part = showcase.elements[IFC_MESH_PART_IDS[0]] as BimElement & { typeId: string; levelId: string; position: { x: number; y: number } };
    const tie = importSourceOf(part);
    if (!tie) throw new Error("The planter names no source");
    const type = showcase.elements[part.typeId] as BimElement;
    const small = (typeRecord: BimElement): ModelState => run(
      { ...showcase, connections: [], elements: Object.fromEntries([part, typeRecord, showcase.elements[part.levelId] as BimElement].map((el) => [el.id, el])) },
      { type: "create_3d_view", viewId: "v3", name: "3D", lookFrom: "south_west", cropBox: { center: { x: part.position.x, y: part.position.y, z: 500 }, halfSize: { x: 1500, y: 1500, z: 1500 }, rotationDeg: 0 } },
    );
    const { x, y } = part.position;
    const element: LinkedSurfaceElement = { globalId: tie.globalId, name: "Planter", ifcClass: "IFCBUILDINGELEMENTPROXY", kind: "other", box: [x - 450, y - 450, 0, x + 450, y + 450, 700] };
    const own = link([], { linkId: tie.referenceId ?? tie.source, versionId: tie.source, versionIds: [tie.source], elements: [element] });
    const stranger = link([], { linkId: "other", modelId: "other", versionId: "o1", versionIds: ["o1"], elements: [element] });
    const loaded = small(type);
    expect(picture(loaded).length).toBeGreaterThan(0);
    expect(picture(loaded, own)).toEqual(picture(loaded));
    const digest = /sha384:[0-9a-f]{96}/g;
    const unknown = small(JSON.parse(JSON.stringify(type).replace(digest, `sha384:${"0".repeat(96)}`)) as BimElement);
    expect(picture(unknown)).toEqual([]);
    expect(picture(unknown, stranger).length).toBeGreaterThan(0);
    expect(picture(unknown, own)).toEqual(picture(unknown, stranger));
  });

  it("goes only from the link it came from, though another carries the same GlobalId", () => {
    const other = link([], { linkId: "link-2", modelId: "link-2", versionId: "w1", versionIds: ["w1"] });
    expect(picture(model, link(), other)).toEqual(picture(model, other));
    expect(picture(model, other)).not.toEqual(picture(model));
  });

  it("goes from one placement of a file and not the other", () => {
    const at = { modelId: "same.ifc", versionId: "v1", versionIds: ["v1"] };
    const second = link([], { ...at, linkId: "link-2", elements: link().elements.map((e) => ({ ...e, box: [e.box[0], e.box[1] + 1500, e.box[2], e.box[3], e.box[4] + 1500, e.box[5]] as const })) });
    expect(picture(model, link([], at), second)).toEqual(picture(model, second));
    expect(picture(model, second)).not.toEqual(picture(model));
  });

  it("stays in both placements when nothing tells them apart", () => {
    const { linkId: _id, ...unnamed } = link([], { modelId: "link-1" });
    const second = { ...unnamed, elements: unnamed.elements.map((e) => ({ ...e, box: [e.box[0], e.box[1] + 1500, e.box[2], e.box[3], e.box[4] + 1500, e.box[5]] as const })) };
    const other = { modelId: "other", versionId: "o1", versionIds: ["o1"] };
    expect(picture(model, unnamed, second)).toEqual(picture(model, { ...unnamed, ...other }, { ...second, ...other }));
    expect(picture(model, unnamed)).toEqual(picture(model));
  });

  it("goes from a newer version that lists the one it came from, and stays where the version isn't known", () => {
    expect(picture(model, link([], { versionId: "v2", versionIds: ["v2", "v1"] }))).toEqual(picture(model));
    const whole = picture(model, link([], { linkId: "other", modelId: "other", versionId: "o1", versionIds: ["o1"] }));
    // Listed, but not ours. Then no list: only the version read counts, and with none named, the model id stands for it.
    expect(picture(model, link([], { versionId: "v9", versionIds: ["v9"] }))).toEqual(whole);
    const { versionIds: _list, ...unlisted } = link();
    expect(picture(model, unlisted)).toEqual(picture(model));
    expect(picture(model, { ...unlisted, versionId: "v2" })).toEqual(whole);
    const { versionId: _version, ...unnamed } = unlisted;
    expect(picture(model, unnamed)).toEqual(whole);
  });

  it("an old import that names no link goes by version, only where one link has it", () => {
    const old: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).map(([id, el]) => {
      if (!importSourceOf(el) || !("provenance" in el)) return [id, el];
      const { ifcReferenceId: _link, ...provenance } = el.provenance as Record<string, unknown>;
      return [id, { ...el, provenance } as unknown as BimElement];
    })) };
    expect(picture(old, link())).toEqual(picture(old));
    const twin = link([], { linkId: "link-2", modelId: "link-2" });
    expect(picture(old, link(), twin)).not.toEqual(picture(old));
  });

  it("stays out while the view hides ours, by hand, by level or by phase", () => {
    const column = oursOf(model, "Column 1");
    const byHand = run(model, { type: "set_view_properties", viewId: "v3", props: { hiddenElementIds: [column.id] } });
    const view = model.elements.v3 as BimElement & { props: object };
    const upper = run(model, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 9000 });
    const byLevel = withRecord(upper, { ...view, props: { ...view.props, level: "Level 2" } });
    const later = run(run(model, { type: "create_phase", phaseId: "later", name: "Later" }), { type: "set_element_phases", ids: [column.id], phaseCreated: "later" });
    const byPhase = run(later, { type: "set_view_properties", viewId: "v3", props: { phaseId: DEFAULT_PHASE_ID } });
    for (const hidden of [byHand, byLevel, byPhase]) expect(picture(hidden, link())).toEqual(picture(hidden));
    expect(picture(byHand)).not.toEqual(picture(model));
    expect(picture(byLevel)).not.toEqual(picture(model));
    expect(picture(byPhase)).not.toEqual(picture(model));
  });

  it("goes with the parts the conversion used, and leaves a part that is still only linked", () => {
    const column = oursOf(model, "Column 1") as BimElement & { provenance: object };
    const whole = withRecord(run(model, { type: "delete_elements", ids: [oursOf(model, "Column 2").id, oursOf(model, "Floor").id] }), { ...column, provenance: { ...column.provenance, ifcPartGlobalIds: [guidOf("Column 2")] } });
    expect(picture(whole, link())).toEqual(picture(whole, link(ALL.filter((n) => n !== "Floor"))));
  });

  it("doesn't use up the linked elements a view can draw", () => {
    const [column] = link().elements.filter((e) => e.name === "Column 2");
    const { elements } = link();
    const copies = Array.from({ length: MAX_LINKED_CONTEXT_ELEMENTS }, () => elements[0] as LinkedSurfaceElement);
    const only = converted(["Wall A"]);
    expect(picture(only, link([], { elements: [...copies, column as LinkedSurfaceElement] }))).toEqual(picture(only, link([], { elements: [column as LinkedSurfaceElement] })));
  });

  it("changes nothing in a model with nothing converted", () => {
    const bare = run({ modelId: "bare", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, VIEW);
    expect(picture(bare, link()).length).toBeGreaterThan(picture(bare).length);
  });

  /** A sheet with the 3D view, kept to a level none of ours is on, so nothing ours is or carries is drawn on it. */
  const keptSheet = (from: ModelState): ModelState => {
    const upper = run(from, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 9000 });
    const view = upper.elements.v3 as BimElement & { props: object };
    const sheet = run(withRecord(upper, { ...view, props: { ...view.props, level: "Level 2" } }), { type: "create_sheet", sheetId: "s", number: "A-1", name: "3D", discipline: "general", titleBlock: "ansi_b_mutinybim" });
    return run(sheet, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v3", center: { x: 180, y: 120 }, scale: 100 });
  };
  /** The sheet drawn, changed by `command` and drawn again, beside the same sheet drawn with nothing kept. */
  const redrawn = (sheet: ModelState, command: object) => {
    const linked3d = [link()];
    const draw = (m: ModelState) => buildSheetBaseScene(m, "s", { projectName: "", linked3d }).primitives;
    const before = draw(sheet);
    const changed = run(sheet, command);
    return { before, after: draw(changed), fresh: draw({ ...changed, elements: { ...changed.elements } }) };
  };

  it("a kept sheet is drawn again when a converted element its view doesn't show goes", () => {
    const { before, after, fresh } = redrawn(keptSheet(model), { type: "delete_elements", ids: [oursOf(model, "Column 1").id] });
    expect(after).toEqual(fresh);
    expect(after).not.toEqual(before);
  });

  it("a kept sheet is drawn again when a door its view doesn't show fills our wall", () => {
    const door = { ...doorFilling(oursOf(model, "Wall A")), width: 900, height: 2100 };
    const { before, after, fresh } = redrawn(keptSheet(withRecord(model, door)), { type: "set_opening_size", elementIds: [door.id], widthMm: 6000, heightMm: 3000 });
    expect(after).toEqual(fresh);
    expect(after).not.toEqual(before);
  });
});
