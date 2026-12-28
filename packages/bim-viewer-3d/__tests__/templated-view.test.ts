/**
 * @jest-environment node
 *
 * The open view with its template applied (`templatedView`): every setting a template can lock, and the same object while
 * the view and its template are the same records, because each element's look is remembered by the settings object.
 */
import { bakeResolvedTemplateProps, VIEW_TEMPLATE_LOCK_GROUP_KEYS, type ModelState, type ViewElement, type ViewTemplateLockKey } from "@permitzip/bim-kernel";
import { templatedView } from "../src/live-display";

const view = (props: object = {}) => ({ id: "v", kind: "view", name: "V", viewType: "three_d", props: { viewTemplateId: "vt", ...props } }) as unknown as ViewElement;
const template = (locks: readonly string[], props: object) => ({ id: "vt", kind: "view_template", name: "T", locks, props });
const model = (elements: object) => ({ elements }) as unknown as ModelState;

const keys = (Object.entries(VIEW_TEMPLATE_LOCK_GROUP_KEYS) as [ViewTemplateLockKey, readonly string[]][]).flatMap(([group, owned]) => owned.map((key) => [group, key] as const));

test.each(keys)("%s: %s comes from the template, only while the template locks it", (group, key) => {
  const own = view({ [key]: "own" });
  expect(templatedView(model({ vt: template([group], { [key]: "template" }) }), own)?.props).toMatchObject({ [key]: "template" });
  expect(templatedView(model({ vt: template([], { [key]: "template" }) }), own)?.props).toMatchObject({ [key]: "own" });
});

test("add-on settings come from the template too, as Detach copies them", () => {
  const own = view({ circuitGraphics: { style: "own", hints: { a: 1 } } });
  const m = model({ vt: template(["pack_props"], { circuitGraphics: { style: "template" } }) });
  const { viewTemplateId: _bound, ...shown } = templatedView(m, own)?.props ?? {};
  expect(shown).toEqual(bakeResolvedTemplateProps(m.elements, own));
});

test("the same view and template give the same object; a changed one of either gives a new answer", () => {
  const own = view();
  const vt = template(["category_overrides"], { hiddenCategories: ["walls"] });
  const first = templatedView(model({ vt }), own);
  expect(templatedView(model({ vt, other: {} }), own)).toBe(first);
  const edited = templatedView(model({ vt: template(["category_overrides"], { hiddenCategories: ["grids"] }) }), own);
  expect(edited?.props).toMatchObject({ hiddenCategories: ["grids"] });
  expect(templatedView(model({ vt }), view({ scale: 48 }))?.props).toMatchObject({ hiddenCategories: ["walls"], scale: 48 });
});

test("a view with no template, or whose template is gone, is the view itself", () => {
  const free = { props: { hiddenCategories: ["walls"] } } as unknown as ViewElement;
  expect(templatedView(model({}), free)).toBe(free);
  const orphan = view({ hiddenCategories: ["walls"] });
  expect(templatedView(model({}), orphan)).toBe(orphan);
  expect(templatedView(model({ vt: { ...template(["category_overrides"], { hiddenCategories: [] }), deleted: true } }), orphan)).toBe(orphan);
  expect(templatedView(model({}), null)).toBeNull();
});
