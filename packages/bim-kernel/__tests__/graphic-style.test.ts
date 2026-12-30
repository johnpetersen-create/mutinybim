/**
 * @jest-environment node
 *
 * Graphic style resolution (Phase 1): the resolver finds a style only for views that name a style set and only for
 * elements the set binds by identity. Nothing calls it from the painters yet, so these tests are the whole contract.
 */
import {
  DEFAULT_SETTINGS,
  ORGANIZATION_PARTITION,
  explainGraphicStyle,
  graphicStyleProblems,
  asElementId,
  asRevision,
  bindingMatchesElement,
  layerGraphicStyle,
  organizationOf,
  resolveGraphicStyle,
  resolveViewProps,
  viewPropSource,
  type BimElement,
  type GraphicStyleEntry,
  type GraphicStyleSetEntry,
  type ModelState,
  type OrganizationEntry,
  type ViewElement,
} from "../src/index";

const org = (id: string, entry: OrganizationEntry, deleted = false) => ({
  id: asElementId(id), version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization" as const, entry, ...(deleted ? { deleted: true } : {}),
});
// Two walls that share the concrete material and the same building role, one structural class and one architectural.
const wall = (id: string, classId: string, extra: Record<string, unknown> = {}) => ({ id: asElementId(id), version: 1, authoredRev: {}, kind: "wall", classId, material: "architecture.concrete", ...extra }) as unknown as BimElement;
const footing = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {}, kind: "component", classId: "struct.footing_pad", category: "footing" }) as unknown as BimElement;
const duct = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {}, kind: "run_segment", classId: "mep.duct" }) as unknown as BimElement;

const WHITE: GraphicStyleEntry = { type: "graphic_style", name: "White cut", fill: "opaque", cutPen: "heavy" };
const SET: GraphicStyleSetEntry = { type: "graphic_style_set", name: "S1", version: 1, bindings: [{ match: { classIds: ["struct.wall", "struct.stem_wall"], elementCategories: ["footing"] }, styleId: "gs-white" }] };

function model(extra: readonly BimElement[] = [], sets: Record<string, GraphicStyleSetEntry> = { "gss-1": SET }): ModelState {
  const els: Record<string, unknown> = {
    "gs-white": org("gs-white", WHITE),
    ...Object.fromEntries(Object.entries(sets).map(([id, s]) => [id, org(id, s)])),
    "w-struct": wall("w-struct", "struct.wall"),
    "w-stem": wall("w-stem", "struct.stem_wall"),
    "w-arch-concrete": wall("w-arch-concrete", "arch.wall"),
    "f-1": footing("f-1"),
    "d-1": duct("d-1"),
    ...Object.fromEntries(extra.map((e) => [e.id, e])),
  };
  return { modelId: "gs", revision: asRevision(0), elements: els as ModelState["elements"], connections: [], settings: DEFAULT_SETTINGS };
}
const view = (props: Record<string, unknown> | undefined): ViewElement => ({ id: asElementId("v"), version: 1, authoredRev: {}, kind: "view", name: "v", viewType: "section", props } as unknown as ViewElement);

describe("resolveGraphicStyle", () => {
  it("returns null for every element when the view names no style set, even if sets and styles are stored", () => {
    const m = model();
    for (const props of [undefined, {}, { cutPattern: "cross" }, { graphicStyleSetId: "" }, { graphicStyleSetId: "gss-missing" }]) {
      for (const id of ["w-struct", "w-stem", "w-arch-concrete", "f-1", "d-1"]) expect(resolveGraphicStyle(m, view(props as never), id)).toBeNull();
    }
  });

  it("styles only the elements the set binds by identity, never by shared material or role", () => {
    const m = model();
    const v = view({ graphicStyleSetId: "gss-1" });
    const hits = ["w-struct", "w-stem", "w-arch-concrete", "f-1", "d-1"].filter((id) => resolveGraphicStyle(m, v, id) !== null);
    expect(hits).toEqual(["w-struct", "w-stem", "f-1"]);
    // The architectural wall has the same material as the structural one and still gets nothing.
    expect((m.elements["w-arch-concrete"] as unknown as { material: string }).material).toBe((m.elements["w-struct"] as unknown as { material: string }).material);
    const r = resolveGraphicStyle(m, v, "w-struct");
    expect(r).toMatchObject({ styleId: "gs-white", setId: "gss-1", setVersion: 1, bindingIndex: 0 });
    expect(r?.style.fill).toBe("opaque");
  });

  it("never matches an empty binding, and ignores deleted elements", () => {
    const empty = { match: {}, styleId: "gs-white" };
    expect(bindingMatchesElement(empty, wall("x", "struct.wall"))).toBe(false);
    expect(bindingMatchesElement({ match: { classIds: [] }, styleId: "gs-white" }, wall("x", "struct.wall"))).toBe(false);
    const m = model([{ ...wall("w-gone", "struct.wall"), deleted: true } as unknown as BimElement]);
    expect(resolveGraphicStyle(m, view({ graphicStyleSetId: "gss-1" }), "w-gone")).toBeNull();
    expect(resolveGraphicStyle(m, view({ graphicStyleSetId: "gss-1" }), "does-not-exist")).toBeNull();
  });

  it("stops at a binding whose style is missing instead of falling through to a broader one", () => {
    const set: GraphicStyleSetEntry = { type: "graphic_style_set", name: "S2", version: 1, bindings: [
      { match: { classIds: ["struct.wall"] }, styleId: "gs-gone" },
      { match: { classIds: ["struct.wall", "arch.wall"] }, styleId: "gs-white" },
    ] };
    expect(resolveGraphicStyle(model([], { "gss-2": set }), view({ graphicStyleSetId: "gss-2" }), "w-struct")).toBeNull();
  });

  it("keeps a view on the set version it names after a newer version is written", () => {
    const v2: GraphicStyleSetEntry = { ...SET, name: "S1 v2", version: 2, supersedes: "gss-1", bindings: [{ match: { classIds: ["struct.wall"] }, styleId: "gs-white" }] };
    const m = model([], { "gss-1": SET, "gss-1b": v2 });
    expect(resolveGraphicStyle(m, view({ graphicStyleSetId: "gss-1" }), "f-1")?.setVersion).toBe(1);
    expect(resolveGraphicStyle(m, view({ graphicStyleSetId: "gss-1b" }), "f-1")).toBeNull();
  });

  it("is a pure read: the model is unchanged and results are repeatable", () => {
    const m = model(); const before = JSON.stringify(m.elements);
    const v = view({ graphicStyleSetId: "gss-1" });
    expect(resolveGraphicStyle(m, v, "w-struct")).toEqual(resolveGraphicStyle(m, v, "w-struct"));
    expect(JSON.stringify(m.elements)).toBe(before);
  });
});

describe("organizationOf", () => {
  it("has no graphic styles unless some were stored, and reads stored ones", () => {
    const empty = organizationOf({ elements: {}, connections: [] });
    // An add-on's built-in styles are listed without being stored, like built-in tag styles.
    expect([...empty.graphicStyleById.values()].filter((st) => !st.builtIn)).toEqual([]);
    expect(empty.graphicStyleSetById.size).toBe(0);
    const o = organizationOf(model());
    expect(o.graphicStyleById.get("gs-white")?.entry.fill).toBe("opaque");
    expect(o.graphicStyleSetById.get("gss-1")?.entry.version).toBe(1);
  });
});

describe("layerGraphicStyle", () => {
  it("lets an item's explicit choice win, including transparent, and tells inherited from authored", () => {
    const out = layerGraphicStyle(WHITE, { fill: "transparent" });
    expect(out.fields).toEqual({ fill: "transparent", cutPen: "heavy" });
    expect(out.sources).toEqual({ fill: "item", cutPen: "style" });
  });
  it("leaves a field neither side sets undefined, so the drawing's own default applies", () => {
    const out = layerGraphicStyle(WHITE, undefined);
    expect(out.fields.hatch).toBeUndefined();
    expect("hatch" in out.fields).toBe(false);
    expect(layerGraphicStyle(null, undefined)).toEqual({ fields: {}, sources: {} });
  });
});

describe("view settings keep their origin through template resolution", () => {
  const tpl = (props: Record<string, unknown>, locks: string[]) => ({ id: asElementId("t"), version: 1, authoredRev: {}, kind: "view_template", name: "T", locks, props }) as unknown as BimElement;
  const els = (t: BimElement) => ({ [t.id]: t }) as unknown as ModelState["elements"];

  it("tells an authored cutPattern from the default", () => {
    expect(viewPropSource({}, view({ cutPattern: "cross" }), "cutPattern")).toBe("view");
    expect(viewPropSource({}, view({}), "cutPattern")).toBe("default");
    expect(viewPropSource({}, view(undefined), "cutPattern")).toBe("default");
  });
  it("lets a locked template group win only for keys the template sets", () => {
    const t = tpl({ graphicStyleSetId: "gss-T" }, ["detail_level"]);
    const v = view({ viewTemplateId: "t", graphicStyleSetId: "gss-V", cutPattern: "solid" });
    expect(viewPropSource(els(t), v, "graphicStyleSetId")).toBe("template");
    expect(viewPropSource(els(t), v, "cutPattern")).toBe("view");
    const unlocked = tpl({ graphicStyleSetId: "gss-T" }, ["visual_style"]);
    expect(viewPropSource(els(unlocked), v, "graphicStyleSetId")).toBe("view");
  });
  it("applies template precedence to the style set the same way it does for cutPattern", () => {
    const t = tpl({ graphicStyleSetId: "gss-1" }, ["detail_level"]);
    const m = { ...model(), elements: { ...model().elements, ...els(t) } } as ModelState;
    // The template's set wins over the view's own, as a locked group does for every other key.
    expect(resolveGraphicStyle(m, view({ viewTemplateId: "t", graphicStyleSetId: "gss-missing" }), "w-struct")?.setId).toBe("gss-1");
    // A template that sets no style set leaves the view's own in force.
    const none = tpl({ cutPattern: "solid" }, ["detail_level"]);
    const m2 = { ...model(), elements: { ...model().elements, ...els(none) } } as ModelState;
    expect(resolveGraphicStyle(m2, view({ viewTemplateId: "t", graphicStyleSetId: "gss-1" }), "w-struct")?.setId).toBe("gss-1");
    // An unlocked template group does not touch it.
    const open = tpl({ graphicStyleSetId: "gss-1" }, ["visual_style"]);
    const m3 = { ...model(), elements: { ...model().elements, ...els(open) } } as ModelState;
    expect(resolveGraphicStyle(m3, view({ viewTemplateId: "t" }), "w-struct")).toBeNull();
  });
});

describe("binding precedence", () => {
  const ARCHETYPE = { match: { classIds: ["struct.wall"] }, styleId: "gs-class" };
  const BROAD = { match: { classIds: ["arch.wall", "struct.wall"], elementCategories: ["footing"] }, styleId: "gs-broad" };
  const CATEGORY = { match: { elementCategories: ["footing"] }, styleId: "gs-cat" };
  const styles = { "gs-class": org("gs-class", { type: "graphic_style", name: "class", fill: "opaque" }), "gs-cat": org("gs-cat", { type: "graphic_style", name: "cat", fill: "hatch" }), "gs-broad": org("gs-broad", { type: "graphic_style", name: "broad", fill: "solid" }) };
  const withSet = (bindings: GraphicStyleSetEntry["bindings"], drop: string[] = []) => {
    const m = model([], { "gss-p": { type: "graphic_style_set", name: "P", version: 1, bindings } });
    const elements = { ...m.elements, ...styles } as Record<string, unknown>;
    for (const d of drop) delete elements[d];
    return { ...m, elements } as ModelState;
  };
  const v = view({ graphicStyleSetId: "gss-p" });
  // A footing that also carries a class id the category binding does not name.
  const both = { ...footing("f-both"), classId: "struct.wall" } as unknown as BimElement;
  const add = (m: ModelState) => ({ ...m, elements: { ...m.elements, "f-both": both } }) as ModelState;

  it("lets a class binding beat a category binding in either array order", () => {
    for (const bindings of [[CATEGORY, ARCHETYPE], [ARCHETYPE, CATEGORY]]) {
      const m = add(withSet(bindings));
      expect(resolveGraphicStyle(m, v, "f-both")?.styleId).toBe("gs-class");
      // The footing by category alone still gets the category style.
      expect(resolveGraphicStyle(m, v, "f-1")?.styleId).toBe("gs-cat");
    }
  });

  it("ranks a binding by the best way it names the element, not by how many lists it has", () => {
    // BROAD lists both a class and a category; it names f-both by class, so it ties with ARCHETYPE and the earlier one wins.
    expect(resolveGraphicStyle(add(withSet([ARCHETYPE, BROAD])), v, "f-both")?.styleId).toBe("gs-class");
    expect(resolveGraphicStyle(add(withSet([BROAD, ARCHETYPE])), v, "f-both")?.styleId).toBe("gs-broad");
    // For f-1 BROAD names it only by category, so a class binding that names it by class would still beat it.
    expect(resolveGraphicStyle(withSet([BROAD, CATEGORY]), v, "f-1")?.styleId).toBe("gs-broad");
  });

  it("never falls from a class binding with a missing style to a category binding, in either order", () => {
    for (const bindings of [[CATEGORY, ARCHETYPE], [ARCHETYPE, CATEGORY]]) {
      const m = add(withSet(bindings, ["gs-class"]));
      expect(resolveGraphicStyle(m, v, "f-both")).toBeNull();
      expect(explainGraphicStyle(m, v, "f-both")).toMatchObject({ status: "unresolved", reason: "style_missing", styleId: "gs-class", setId: "gss-p" });
    }
  });

  it("puts an item's own style reference above the set's binding, and reports a missing one without using the set", () => {
    const m = add(withSet([ARCHETYPE, CATEGORY]));
    expect(resolveGraphicStyle(m, v, "f-both", { styleRef: "gs-cat" })).toMatchObject({ styleId: "gs-cat", source: "item" });
    expect(explainGraphicStyle(m, v, "f-both", { styleRef: "gs-nope" })).toEqual({ status: "unresolved", reason: "item_style_missing", styleId: "gs-nope" });
    // An item reference stands without any style set on the view.
    expect(resolveGraphicStyle(m, view({}), "f-both", { styleRef: "gs-class" })?.styleId).toBe("gs-class");
    // Its own field overrides still sit above the referenced style.
    const picked = resolveGraphicStyle(m, v, "f-both", { styleRef: "gs-class" })!;
    expect(layerGraphicStyle(picked.style, { fill: "transparent" }).fields.fill).toBe("transparent");
  });
});

describe("missing references are reported, not replaced", () => {
  it("tells none from unresolved, and lists dangling references", () => {
    const m = model();
    expect(explainGraphicStyle(m, view({}), "w-struct")).toEqual({ status: "none" });
    expect(explainGraphicStyle(m, view({ graphicStyleSetId: "gss-1" }), "w-arch-concrete")).toEqual({ status: "none" });
    expect(explainGraphicStyle(m, view({ graphicStyleSetId: "gss-gone" }), "w-struct")).toEqual({ status: "unresolved", reason: "set_missing", setId: "gss-gone", styleId: null });
    expect(graphicStyleProblems(m, view({}))).toEqual([]);
    expect(graphicStyleProblems(m, view({ graphicStyleSetId: "gss-1" }))).toEqual([]);
    expect(graphicStyleProblems(m, view({ graphicStyleSetId: "gss-gone" }))).toEqual([{ code: "set_missing", setId: "gss-gone" }]);
    const dangling = model([], { "gss-d": { type: "graphic_style_set", name: "D", version: 1, bindings: [{ match: { classIds: ["x"] }, styleId: "gs-gone" }, { match: {}, styleId: "gs-white" }] } });
    expect(graphicStyleProblems(dangling, view({ graphicStyleSetId: "gss-d" }))).toEqual([
      { code: "style_missing", setId: "gss-d", bindingIndex: 0, styleId: "gs-gone" },
      { code: "empty_binding", setId: "gss-d", bindingIndex: 1 },
    ]);
  });
});

describe("template semantics match cutPattern", () => {
  const tpl = (props: Record<string, unknown>, locks: string[]) => ({ id: asElementId("t"), version: 1, authoredRev: {}, kind: "view_template", name: "T", locks, props }) as unknown as BimElement;
  const withTpl = (t: BimElement) => ({ ...model(), elements: { ...model().elements, [t.id]: t } }) as ModelState;

  it("keeps the view's own value when a locked detail_level group leaves the key out, for graphicStyleSetId exactly as for cutPattern", () => {
    const m = withTpl(tpl({ detailLevel: "fine" }, ["detail_level"]));
    const v = view({ viewTemplateId: "t", cutPattern: "solid", graphicStyleSetId: "gss-1" });
    const effective = (key: "cutPattern" | "graphicStyleSetId") => (resolveViewPropsOf(m, v) as Record<string, unknown>)[key];
    expect(effective("cutPattern")).toBe("solid");
    expect(effective("graphicStyleSetId")).toBe("gss-1");
    expect(viewPropSource(m.elements, v, "cutPattern")).toBe("view");
    expect(viewPropSource(m.elements, v, "graphicStyleSetId")).toBe("view");
  });
});

function resolveViewPropsOf(m: ModelState, v: ViewElement) { return resolveViewProps(m.elements, v).props; }
