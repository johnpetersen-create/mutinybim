/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildViewScene, planAutoTags, type ViewElement } from "@permitzip/bim-kernel";
import { DECK_COMPOSITE_SYMBOL } from "@permitzip/bim-pack-structural";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { livePlanSymbols } from "../src/live-plan-graphics";

installFirstPartyAddOns();

const slabNote = "CONC SLAB REINF WITH";
const placedNote = "VERIFY DECK";
function plans(floorDeck = false) {
  const m = twoLevels("plan-keys");
  m.ok({
    type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", ...(floorDeck ? { classId: "struct.floor_deck", values: { mark: "FD-1" } } : {}),
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 9500, y: 0 }, { x: 9500, y: 9500 }, { x: 0, y: 9500 }] },
    size: { thicknessMm: 152.4 },
  });
  const add = (viewId: string, props: NonNullable<ViewElement["props"]>) => m.ok({
    type: "create_view", viewId, name: viewId, viewType: "floor_plan", props: { level: "Level 1", scale: 48, discipline: "structure", ...props },
  });
  add("framing", {});
  add("other", {});
  add("architect", { discipline: "architecture" });
  add("off", { categoryOverrides: { "drafting:components": { visible: false } } });
  const place = (ownerId: string) => m.ok({
    type: "add_drawing_item", itemId: ownerId + "-symbol", ownerId, shape: "component", points: [{ x: 4500, y: 4200 }],
    component: { symbolId: DECK_COMPOSITE_SYMBOL, options: { viewScale: 48, linkedSlab: "floor", note: placedNote } },
  });
  const live = (id: string, hidden?: (id: string) => boolean, owner = "floor") => {
    const view = m.head.elements[id];
    if (view?.kind !== "view") throw new Error("Missing plan");
    return livePlanSymbols(m.head, {
      view, levelId: view.props?.level ?? "", scale: 48, detail: "medium", levels: null, hasBody: () => true, hidden,
    }).texts.filter((t) => t.owner === owner).map((t) => t.text).join(" ");
  };
  const print = (id: string) => JSON.stringify(buildViewScene(m.head, id).scene);
  const tags = (id: string) => planAutoTags(m.head, id, { categories: ["slab"], idPrefix: "floor-label" });
  const hideSymbol = (viewId: string) => m.ok({ type: "set_view_properties", viewId, props: { hiddenElementIds: [viewId + "-symbol"] } });
  return { m, add, place, live, print, hideSymbol, tags };
}

it("uses the printed discipline for a live structural slab key and leaves architectural floors plain", () => {
  const { live, print } = plans();
  for (const render of [print, live]) {
    expect(render("framing")).toContain(slabNote);
    expect(render("architect")).not.toContain(slabNote);
  }
});

it("replaces the key only where the linked composite symbol is shown", () => {
  const { live, print, place } = plans();
  place("framing");
  place("off");
  expect(print("framing")).toContain(placedNote);
  expect(print("off")).not.toContain(placedNote);
  for (const render of [print, live]) {
    expect(render("framing")).not.toContain(slabNote);
    expect(render("other")).toContain(slabNote);
    expect(render("off")).toContain(slabNote);
  }
  expect(live("framing", (id) => id === "framing-symbol")).toContain(slabNote);
});

it("hides the placed symbol itself when its id is hidden and restores the automatic key", () => {
  const { live, print, place, hideSymbol } = plans();
  place("framing");
  hideSymbol("framing");
  expect(print("framing")).not.toContain(placedNote);
  for (const render of [print, live]) expect(render("framing")).toContain(slabNote);
});

it("keeps the default tag available on a floor deck without an automatic note", () => {
  const { tags, place } = plans(true);
  place("framing");
  place("off");
  expect(tags("framing").skipped).toContainEqual(expect.objectContaining({ elementId: "floor", code: "plan_key" }));
  for (const id of ["other", "off"]) expect(tags(id)).toMatchObject({ items: [{ elementId: "floor", text: "FD-1" }], skipped: [] });
});

function columnPlans() {
  const { m, add, live, print } = plans();
  m.ok({
    type: "create_element", elementId: "col", kind: "column", classId: "struct.column_steel", levelId: "L1",
    placement: { kind: "point", position: { x: 4000, y: 4000 } }, size: { widthMm: 203, depthMm: 203, heightMm: 4000 },
    values: { "struct.section": "W10X33", mark: "C-1" },
  });
  return { m, add, print, live: (id: string) => live(id, undefined, "col") };
}

it("resolves a plan's stored level name to the steel column's start level ID", () => {
  const { live, print } = columnPlans();
  for (const render of [live, print]) expect(render("framing")).toContain("W10X33");
});

it.each(["tags", "drafting:tags"])("suppresses the full column key with %s turned off", (category) => {
  const { add, live, print } = columnPlans();
  add("no-tags", { categoryOverrides: { [category]: { visible: false } } });
  for (const render of [print, live]) expect(render("no-tags")).not.toContain("W10X33");
});

it("replaces the column key with an explicit tag only in the owning plan", () => {
  const { m, live, print } = columnPlans();
  m.ok({
    type: "add_drawing_item", itemId: "column-tag", ownerId: "framing", shape: "tag", points: [{ x: 5200, y: 4300 }],
    tag: { elementId: "col", template: "mark", leader: true },
  });
  expect(print("framing")).toContain("C-1");
  for (const render of [print, live]) {
    expect(render("framing")).not.toContain("W10X33");
    expect(render("other")).toContain("W10X33");
  }
});
