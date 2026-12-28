/**
 * @jest-environment node
 *
 * Graphic styles, Phase 2A: writing, versioning, referencing, gating and deleting graphic styles and style sets.
 * Older peers are simulated with `withUpgradePolicy` (a peer set that lacks the feature).
 */
import {
  DEFAULT_SETTINGS,
  GRAPHIC_STYLES_FEATURE,
  asRevision,
  captureDetailAssembly,
  modifyCommand,
  canonicalJson,
  commandSchema,
  organizationOf,
  planCommit,
  resolveGraphicStyle,
  withUpgradePolicy,
  withoutUpgrades,
  type Changeset,
  type ModelState,
  type ViewElement,
} from "../src/index";

const actor = { id: "avery", name: "Avery", kind: "human" as const };
let seq = 0;
const ALL = () => true;
const OLDER = (f: string) => f !== GRAPHIC_STYLES_FEATURE;

type Out = { ok: true; model: ModelState; changeset: Changeset } | { ok: false; message: string; code: string };
function tryRun(head: ModelState, command: unknown, history: readonly Changeset[] = [], policy: (f: string) => boolean = ALL): Out {
  seq += 1;
  const parsed = commandSchema.safeParse(command);
  if (!parsed.success) return { ok: false, code: "schema", message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const d = withUpgradePolicy(policy, () => planCommit(head, history, { idempotencyKey: `gsc-${seq}`, baseRevision: head.revision, actor, command: parsed.data }, () => "2026-12-23T00:00:00Z"));
  return d.ok ? { ok: true, model: d.model, changeset: d.changeset } : { ok: false, code: d.error.code, message: d.error.message };
}
function run(head: ModelState, command: unknown, history: readonly Changeset[] = [], policy: (f: string) => boolean = ALL): ModelState {
  const r = tryRun(head, command, history, policy);
  if (!r.ok) throw new Error(`${(command as { type: string }).type}: ${r.message}`);
  return r.model;
}
const refused = (r: Out, match: RegExp | string) => {
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.message).toMatch(match instanceof RegExp ? match : new RegExp(match.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
};

const STYLE = { type: "create_graphic_style", styleId: "gs-white", name: "White cut", fill: "opaque", cutPen: "heavy" };
const STYLE2 = { type: "create_graphic_style", styleId: "gs-hatch", name: "Stipple", fill: "hatch", hatch: "dots", tone: "ink" };
const bind = (styleId = "gs-white", match: Record<string, unknown> = { classIds: ["struct.wall"] }) => ({ match, styleId });
const SET1 = { type: "create_graphic_style_set", setId: "gss-1", name: "Set", version: 1, bindings: [bind()] };

function base(): ModelState {
  let m: ModelState = { modelId: "gsc", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "create_view", viewId: "v-1", name: "Section", viewType: "floor_plan", props: { level: "lvl-1" } });
  return m;
}
function withStyles(): ModelState {
  return run(run(run(base(), STYLE), STYLE2), SET1);
}

describe("creating styles and style sets", () => {
  it("stores them as organization entries that read back, and survive a save and reopen", () => {
    const m = withStyles();
    const o = organizationOf(m);
    expect(o.graphicStyleById.get("gs-white")?.entry).toMatchObject({ type: "graphic_style", fill: "opaque", cutPen: "heavy" });
    expect(o.graphicStyleSetById.get("gss-1")?.entry).toMatchObject({ version: 1, bindings: [{ match: { classIds: ["struct.wall"] }, styleId: "gs-white" }] });
    const reopened = JSON.parse(canonicalJson(m)) as ModelState;
    expect(organizationOf(reopened).graphicStyleSetById.get("gss-1")?.entry.bindings).toHaveLength(1);
    expect(canonicalJson(reopened)).toBe(canonicalJson(m));
  });

  it("refuses unknown fields and offers no way to edit a style or set in place", () => {
    refused(tryRun(base(), { ...STYLE, colour: "red" }), "colour");
    refused(tryRun(withStyles(), { ...SET1, setId: "gss-x", extra: 1 }), "extra");
    for (const type of ["update_graphic_style", "update_graphic_style_set", "set_graphic_style"]) expect(commandSchema.safeParse({ type, styleId: "gs-white", name: "x" }).success).toBe(false);
    refused(tryRun(withStyles(), STYLE), /already used/);
    refused(tryRun(withStyles(), { ...STYLE, name: "Changed" }), /already used/);
  });

  it("rejects styles that say nothing or contradict themselves", () => {
    refused(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "Nothing" }), /at least one setting/);
    refused(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "x", fill: "opaque", hatch: "dots" }), /only goes with fill "hatch"/);
    refused(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "x", fill: "hatch" }), /needs a hatch pattern/);
    refused(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "x", fill: "opaque", grey: 0.5 }), /only goes with fill "solid"/);
    refused(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "x", cutPen: "ultra" }), "cutPen");
    expect(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "x", fill: "transparent" }).ok).toBe(true);
  });
});

describe("binding validation", () => {
  it("rejects empty bindings and bindings to missing styles", () => {
    const m = run(base(), STYLE);
    refused(tryRun(m, { ...SET1, bindings: [] }), "bindings");
    refused(tryRun(m, { ...SET1, bindings: [bind("gs-white", {})] }), /name at least one class id or element category/);
    refused(tryRun(m, { ...SET1, bindings: [bind("gs-white", { classIds: [] })] }), /name at least one/);
    refused(tryRun(m, { ...SET1, bindings: [bind("gs-white", { classIds: ["  "] })] }), "classIds");
    refused(tryRun(m, { ...SET1, bindings: [bind("gs-gone")] }), /does not exist/);
    refused(tryRun(m, { ...SET1, bindings: [bind("gs-white"), bind("gs-gone", { elementCategories: ["footing"] })] }), /Binding 2/);
    // Nothing material or role based can be written.
    refused(tryRun(m, { ...SET1, bindings: [{ match: { materialId: "concrete" }, styleId: "gs-white" }] }), "materialId");
    refused(tryRun(m, { ...SET1, bindings: [{ match: { role: "architecture" }, styleId: "gs-white" }] }), "role");
  });
});

describe("version transitions", () => {
  const V2 = { type: "create_graphic_style_set", setId: "gss-2", name: "Set", version: 2, supersedes: "gss-1", bindings: [bind("gs-hatch", { classIds: ["struct.wall"] })] };

  it("accepts a first version and the very next one", () => {
    const m = run(withStyles(), V2);
    expect(organizationOf(m).graphicStyleSetById.get("gss-2")?.entry).toMatchObject({ version: 2, supersedes: "gss-1" });
    // The old version is untouched.
    expect(organizationOf(m).graphicStyleSetById.get("gss-1")?.entry.bindings[0]?.styleId).toBe("gs-white");
  });
  it("refuses version 1 that supersedes, a later version that supersedes nothing, a skipped number and a missing predecessor", () => {
    const m = withStyles();
    refused(tryRun(m, { ...SET1, setId: "gss-b", supersedes: "gss-1" }), /supersedes nothing/);
    refused(tryRun(m, { ...V2, supersedes: undefined }), /must say which version/);
    refused(tryRun(m, { ...V2, version: 3 }), /has to be version 2/);
    refused(tryRun(m, { ...V2, version: 1 }), /supersedes nothing/);
    refused(tryRun(m, { ...V2, supersedes: "gss-nope" }), /no style set/);
  });
  it("refuses branching from a version that already has a successor", () => {
    const m = run(withStyles(), V2);
    refused(tryRun(m, { ...V2, setId: "gss-2b" }), /already superseded/);
    expect(tryRun(m, { ...V2, setId: "gss-3", version: 3, supersedes: "gss-2" }).ok).toBe(true);
  });
});

describe("references from views, templates and drawing items", () => {
  const item = { type: "add_drawing_item", itemId: "i-1", ownerId: "v-1", shape: "line", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };

  it("accepts live references and refuses missing ones", () => {
    const m = withStyles();
    const v = run(m, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    expect((v.elements["v-1"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
    refused(tryRun(m, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-gone" } }), /no graphic style set/);
    refused(tryRun(m, { type: "create_view", viewId: "v-2", name: "x", viewType: "floor_plan", props: { level: "lvl-1", graphicStyleSetId: "gss-gone" } }), /no graphic style set/);
    refused(tryRun(m, { type: "create_view_template", viewTemplateId: "t-1", name: "T", locks: ["detail_level"], props: { graphicStyleSetId: "gss-gone" } }), /no graphic style set/);
    expect(tryRun(m, { type: "create_view_template", viewTemplateId: "t-1", name: "T", locks: ["detail_level"], props: { graphicStyleSetId: "gss-1" } }).ok).toBe(true);
    const i = run(m, { ...item, styleRef: "gs-white" });
    expect((i.elements["i-1"] as { styleRef?: string }).styleRef).toBe("gs-white");
    refused(tryRun(m, { ...item, styleRef: "gs-gone" }), /no graphic style/);
    refused(tryRun(m, { ...item, shape: "text", text: "hi", points: [{ x: 0, y: 0 }], styleRef: "gs-white" }), /can't take a graphic style/);
  });

  it("clears a reference with null and leaves it alone when absent", () => {
    let m = run(withStyles(), { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    m = run(m, { type: "set_view_properties", viewId: "v-1", props: { cutPattern: "solid" } });
    expect((m.elements["v-1"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
    m = run(m, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: null } });
    expect((m.elements["v-1"] as ViewElement).props).not.toHaveProperty("graphicStyleSetId");
    let i = run(withStyles(), { ...item, styleRef: "gs-white" });
    i = run(i, { type: "update_drawing_item", itemId: "i-1", lineStyle: { weight: "wide" } });
    expect((i.elements["i-1"] as { styleRef?: string }).styleRef).toBe("gs-white");
    i = run(i, { type: "update_drawing_item", itemId: "i-1", styleRef: null });
    expect(i.elements["i-1"]).not.toHaveProperty("styleRef");
  });

  it("keeps a reference through copy, and through delete then undo (restore)", () => {
    let m = run(withStyles(), { ...item, styleRef: "gs-white" });
    m = run(m, { type: "create_view", viewId: "v-3", name: "Detail", viewType: "detail" });
    const copied = run(m, { type: "copy_drawing_items", itemIds: ["i-1"], toOwnerId: "v-3", idPrefix: "cp" });
    expect(Object.values(copied.elements).filter((e) => e.kind === "drawing_item" && (e as { styleRef?: string }).styleRef === "gs-white")).toHaveLength(2);
    const del = tryRun(m, { type: "delete_drawing_item", itemId: "i-1" });
    if (!del.ok) throw new Error(del.message);
    const undone = withoutUpgrades(() => tryRun(del.model, { type: "undo", revision: del.changeset.revision }, [del.changeset], OLDER));
    if (!undone.ok) throw new Error(undone.message);
    expect((undone.model.elements["i-1"] as { styleRef?: string }).styleRef).toBe("gs-white");
  });

  it("keeps a view's set through undo of a later edit, and a template's set through undo", () => {
    const a = tryRun(withStyles(), { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    if (!a.ok) throw new Error(a.message);
    const b = tryRun(a.model, { type: "set_view_properties", viewId: "v-1", props: { cutPattern: "solid" } }, [a.changeset]);
    if (!b.ok) throw new Error(b.message);
    const undone = withoutUpgrades(() => tryRun(b.model, { type: "undo", revision: b.changeset.revision }, [a.changeset, b.changeset], OLDER));
    if (!undone.ok) throw new Error(undone.message);
    expect((undone.model.elements["v-1"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
  });
});

describe("older peers", () => {
  const item = { type: "add_drawing_item", itemId: "i-1", ownerId: "v-1", shape: "line", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };

  it("refuses every write that names a style, and every write of a style, while a peer lacks the feature", () => {
    const m = withStyles();
    const all: unknown[] = [
      STYLE, SET1,
      { type: "delete_graphic_style", styleId: "gs-hatch" },
      { type: "delete_graphic_style_set", setId: "gss-1" },
      { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } },
      { type: "create_view", viewId: "v-9", name: "x", viewType: "floor_plan", props: { level: "lvl-1", graphicStyleSetId: "gss-1" } },
      { type: "create_view_template", viewTemplateId: "t-9", name: "T9", locks: ["detail_level"], props: { graphicStyleSetId: "gss-1" } },
      { ...item, styleRef: "gs-white" },
    ];
    for (const c of all) {
      const cmd = (c as { type: string; styleId?: string; setId?: string; viewId?: string });
      const target = cmd.type === "create_graphic_style" ? { ...(c as object), styleId: "gs-new" } : cmd.type === "create_graphic_style_set" ? { ...(c as object), setId: "gss-new" } : c;
      refused(tryRun(m, target, [], OLDER), /older version/);
      expect(tryRun(m, target, [], ALL).ok || cmd.type === "create_view").toBe(true);
    }
    // The update path of a template names the set too.
    const t = run(m, { type: "create_view_template", viewTemplateId: "t-1", name: "T", locks: ["detail_level"], props: {} });
    refused(tryRun(t, { type: "update_view_template", viewTemplateId: "t-1", props: { graphicStyleSetId: "gss-1" } }, [], OLDER), /older version/);
    expect(tryRun(t, { type: "update_view_template", viewTemplateId: "t-1", props: { graphicStyleSetId: "gss-1" } }).ok).toBe(true);
  });

  it("refuses to clear, replace or bake in a reference while a peer can't read styles, and leaves every other write alone", () => {
    let m = run(withStyles(), { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    m = run(m, { ...item, styleRef: "gs-white" });
    m = run(m, { type: "create_view_template", viewTemplateId: "t-1", name: "T", locks: ["detail_level"], props: { graphicStyleSetId: "gss-1" } });
    m = run(m, { type: "create_view", viewId: "v-b", name: "Bound", viewType: "floor_plan", props: { level: "lvl-1", viewTemplateId: "t-1" } });
    const clears: unknown[] = [
      { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: null } },
      { type: "update_view_template", viewTemplateId: "t-1", props: { graphicStyleSetId: null } },
      { type: "update_drawing_item", itemId: "i-1", styleRef: null },
      { type: "delete_view_template", viewTemplateId: "t-1" },
      { type: "set_view_properties", viewId: "v-b", props: { viewTemplateId: null } },
    ];
    for (const c of clears) {
      refused(tryRun(m, c, [], OLDER), /older version/);
      expect(tryRun(m, c, [], ALL).ok).toBe(true);
    }
    // Replacing one style with another is a change too.
    const other = run(m, { ...SET1, setId: "gss-o", name: "Other" });
    refused(tryRun(other, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-o" } }, [], OLDER), /older version/);
    // Writes that leave the reference as it is stay allowed, and keep it.
    const edited = run(m, { type: "set_view_properties", viewId: "v-1", props: { cutPattern: "solid" } }, [], OLDER);
    expect((edited.elements["v-1"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
    const moved = run(m, { type: "update_drawing_item", itemId: "i-1", lineStyle: { weight: "wide" } }, [], OLDER);
    expect((moved.elements["i-1"] as { styleRef?: string }).styleRef).toBe("gs-white");
    const same = run(m, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } }, [], OLDER);
    expect((same.elements["v-1"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
    // Nothing to clear: no gate. A view without a reference can still be cleared by anyone.
    expect(tryRun(m, { type: "set_view_properties", viewId: "v-b", props: { graphicStyleSetId: null } }, [], OLDER).ok).toBe(true);
  });

  it("undo of a clear (made by a compatible client) restores the reference, even in a mixed session", () => {
    let m = run(withStyles(), { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    m = run(m, { ...item, styleRef: "gs-white" });
    const a = tryRun(m, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: null } });
    if (!a.ok) throw new Error(a.message);
    const b = tryRun(a.model, { type: "update_drawing_item", itemId: "i-1", styleRef: null }, [a.changeset]);
    if (!b.ok) throw new Error(b.message);
    const u2 = withoutUpgrades(() => tryRun(b.model, { type: "undo", revision: b.changeset.revision }, [a.changeset, b.changeset], OLDER));
    if (!u2.ok) throw new Error(u2.message);
    expect((u2.model.elements["i-1"] as { styleRef?: string }).styleRef).toBe("gs-white");
    const u1 = withoutUpgrades(() => tryRun(u2.model, { type: "undo", revision: a.changeset.revision }, [a.changeset, b.changeset], OLDER));
    if (!u1.ok) throw new Error(u1.message);
    expect((u1.model.elements["v-1"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
  });

  it("template detach and deletion bake the set onto a view, and need compatible peers", () => {
    let m = run(withStyles(), { type: "create_view_template", viewTemplateId: "t-1", name: "T", locks: ["detail_level"], props: { graphicStyleSetId: "gss-1" } });
    m = run(m, { type: "create_view", viewId: "v-b", name: "Bound", viewType: "floor_plan", props: { level: "lvl-1", viewTemplateId: "t-1" } });
    const detached = run(m, { type: "set_view_properties", viewId: "v-b", props: { viewTemplateId: null } });
    expect((detached.elements["v-b"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
    const deleted = run(m, { type: "delete_view_template", viewTemplateId: "t-1" });
    expect((deleted.elements["v-b"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
    // Discarding the template's settings on detach drops nothing the view owned, so it is not a clear.
    expect(tryRun(m, { type: "set_view_properties", viewId: "v-b", props: { viewTemplateId: null }, resetTemplateProps: true }, [], OLDER).ok).toBe(true);
  });

  it("copying or duplicating something styled writes new references, so it needs compatible peers too", () => {
    let m = run(withStyles(), { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    m = run(m, { ...item, styleRef: "gs-white" });
    m = run(m, { type: "create_view", viewId: "v-3", name: "Detail", viewType: "detail" });
    refused(tryRun(m, { type: "duplicate_view", viewId: "v-1", newViewId: "v-dup" }, [], OLDER), /older version/);
    refused(tryRun(m, { type: "copy_drawing_items", itemIds: ["i-1"], toOwnerId: "v-3", idPrefix: "cp" }, [], OLDER), /older version/);
    const dup = run(m, { type: "duplicate_view", viewId: "v-1", newViewId: "v-dup" });
    expect((dup.elements["v-dup"] as ViewElement).props?.graphicStyleSetId).toBe("gss-1");
    expect(Object.values(dup.elements).filter((e) => e.kind === "drawing_item" && (e as { styleRef?: string }).styleRef === "gs-white")).toHaveLength(2);
    // Unstyled copies are untouched by the gate.
    const plain = run(m, { type: "create_view", viewId: "v-p", name: "Plain", viewType: "floor_plan", props: { level: "lvl-1" } });
    expect(tryRun(plain, { type: "duplicate_view", viewId: "v-p", newViewId: "v-p2" }, [], OLDER).ok).toBe(true);
  });

  it("gates extended hatch patterns on cad standards as well", () => {
    const noCad = (f: string) => f !== "drafting:cad_standards";
    refused(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "x", fill: "hatch", hatch: "dots", tone: "halftone" }, [], noCad), /older version/);
    expect(tryRun(base(), { type: "create_graphic_style", styleId: "s", name: "x", fill: "opaque", cutPen: "heavy" }, [], noCad).ok).toBe(true);
  });
});

describe("deleting what is referenced", () => {
  const item = { type: "add_drawing_item", itemId: "i-1", ownerId: "v-1", shape: "line", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], styleRef: "gs-hatch" };

  it("refuses to delete a style a set binds or an item names, and a set a view, template or newer version uses", () => {
    let m = withStyles();
    refused(tryRun(m, { type: "delete_graphic_style", styleId: "gs-white" }), /still used by style set "Set"/);
    m = run(m, item);
    refused(tryRun(m, { type: "delete_graphic_style", styleId: "gs-hatch" }), /drawing item i-1/);
    m = run(m, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    refused(tryRun(m, { type: "delete_graphic_style_set", setId: "gss-1" }), /view "Section"/);
    m = run(m, { type: "create_view_template", viewTemplateId: "t-1", name: "T", locks: ["detail_level"], props: { graphicStyleSetId: "gss-1" } });
    refused(tryRun(m, { type: "delete_graphic_style_set", setId: "gss-1" }), /view template "T"|view "Section"/);
    const v2 = run(m, { type: "create_graphic_style_set", setId: "gss-2", name: "Set", version: 2, supersedes: "gss-1", bindings: [bind("gs-white", { classIds: ["x"] })] });
    m = run(v2, { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: null } });
    m = run(m, { type: "delete_view_template", viewTemplateId: "t-1" });
    refused(tryRun(m, { type: "delete_graphic_style_set", setId: "gss-1" }), /newer version/);
  });

  it("deletes once nothing refers to it, and undo brings it back", () => {
    const m = withStyles();
    const d = tryRun(m, { type: "delete_graphic_style_set", setId: "gss-1" });
    if (!d.ok) throw new Error(d.message);
    expect(organizationOf(d.model).graphicStyleSetById.has("gss-1")).toBe(false);
    const d2 = tryRun(d.model, { type: "delete_graphic_style", styleId: "gs-white" }, [d.changeset]);
    if (!d2.ok) throw new Error(d2.message);
    const undone = withoutUpgrades(() => tryRun(d2.model, { type: "undo", revision: d2.changeset.revision }, [d.changeset, d2.changeset], OLDER));
    if (!undone.ok) throw new Error(undone.message);
    expect(organizationOf(undone.model).graphicStyleById.has("gs-white")).toBe(true);
    refused(tryRun(m, { type: "delete_graphic_style", styleId: "gs-nope" }), /no graphic style/);
  });

  it("lets a dangling reference exist only by removal outside these commands, and reports it", () => {
    // A view that names a set which later vanishes (e.g. a record restored from elsewhere) resolves to nothing, never to another style.
    const m = run(withStyles(), { type: "set_view_properties", viewId: "v-1", props: { graphicStyleSetId: "gss-1" } });
    const gone = { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => id !== "gss-1")) } as ModelState;
    expect(resolveGraphicStyle(gone, m.elements["v-1"] as ViewElement, "w-1")).toBeNull();
  });
});

describe("copy, modify and reusable-detail workflows", () => {
  const styled = () => {
    let m = withStyles();
    m = run(m, { type: "create_view", viewId: "v-d", name: "Detail", viewType: "detail" });
    m = run(m, { type: "add_drawing_item", itemId: "i-a", ownerId: "v-d", shape: "line", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], styleRef: "gs-white" });
    m = run(m, { type: "add_drawing_item", itemId: "i-b", ownerId: "v-d", shape: "line", points: [{ x: 0, y: 50 }, { x: 100, y: 50 }] });
    return m;
  };

  it.each([
    ["copy", { op: "copy", delta: { x: 0, y: 200 } }],
    ["mirror copy", { op: "mirror", a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, copy: true }],
    ["array", { op: "array", count: 3, delta: { x: 0, y: 300 } }],
    ["rotate copy", { op: "rotate", center: { x: 0, y: 0 }, angleDeg: 90, copy: true }],
  ])("%s keeps the style reference on the new items and not on unstyled ones", (_name, op) => {
    const m = styled();
    const items = Object.values(m.elements).filter((e) => e.kind === "drawing_item" && e.ownerId === "v-d") as unknown as Array<{ id: string; ownerId: string; styleRef?: string; deleted?: true }>;
    const r = modifyCommand(items as never, ["i-a", "i-b"], op as never, "v-d", "mod");
    if (!r.ok) throw new Error(r.reason);
    const out = run(m, r.command);
    const after = Object.values(out.elements).filter((e) => e.kind === "drawing_item" && e.ownerId === "v-d" && !(e as { deleted?: true }).deleted) as unknown as Array<{ id: string; styleRef?: string }>;
    const styledNow = after.filter((i) => i.styleRef === "gs-white");
    expect(styledNow.length).toBeGreaterThanOrEqual(2);
    expect(after.filter((i) => i.styleRef === undefined).length).toBeGreaterThanOrEqual(2);
    for (const i of after) if (i.id.includes("-i-b") || i.id === "i-b") expect(i.styleRef).toBeUndefined();
    // And the copy of a styled item is a new write of a reference: an older peer refuses it.
    refused(tryRun(m, r.command, [], OLDER), /older version/);
  });

  it("refuses to save a styled item into a reusable detail, by item id, and saves once the reference is off", () => {
    let m = styled();
    const opts = { id: "d-1", name: "D", discipline: "architecture", category: "general" };
    const bad = captureDetailAssembly(m, "v-d", opts as never);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.unsupported).toEqual([expect.objectContaining({ itemId: "i-a", reason: expect.stringMatching(/graphic style/) })]);
      expect(bad.message).toMatch(/Nothing was saved/);
    }
    m = run(m, { type: "update_drawing_item", itemId: "i-a", styleRef: null });
    expect(captureDetailAssembly(m, "v-d", opts as never).ok).toBe(true);
  });
});
