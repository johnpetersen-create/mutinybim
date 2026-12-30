/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
import { draftElements, freezeElements } from "../src/store";
import { instancesOfType, liveTypeMemberIds } from "../src/elements/types";
import type { BimElement } from "../src/types";

it("keeps type membership in model order without caching mutable drafts or sharing returned lists", () => {
  const entry = (id: string, typeId: string) => ({ id, typeId, kind: "component" }) as BimElement;
  const before = { a: entry("a", "t"), b: entry("b", "u"), c: entry("c", "t") };
  const ids = (els: typeof before | Record<string, BimElement>, type: string) => instancesOfType(els, type).map((el) => el.id);
  expect(ids(before, "t")).toEqual(["a", "c"]);
  instancesOfType(before, "t").pop();
  expect(ids(before, "t")).toEqual(["a", "c"]);
  const edit = draftElements(before);
  expect(ids(edit, "u")).toEqual(["b"]);
  edit["a"] = entry("a", "u");
  delete edit["c"];
  expect(ids(edit, "u")).toEqual(["a", "b"]);
  expect(ids(freezeElements(edit), "t")).toEqual([]);
  expect(ids(before, "t")).toEqual(["a", "c"]);
});

it("keeps live type coverage separate from edit membership and fresh across drafts", () => {
  const placed = (id: string, kind: string, typeId = "t", deleted = false) =>
    ({ id, kind, typeId, deleted }) as unknown as BimElement;
  const model = freezeElements({
    part: placed("part", "part"), gone: placed("gone", "component", "t", true),
    custom: placed("custom", "vendor.grille"), other: placed("other", "part", "u"),
  });
  const types = new Set(["t", "u"]);
  const members = liveTypeMemberIds(model, types);
  expect(members.get("t")).toEqual(["part", "custom"]);
  expect(members.get("u")).toEqual(["other"]);
  members.get("t")?.pop();
  expect(liveTypeMemberIds(model, types).get("t")).toEqual(["part", "custom"]);
  const draft = draftElements(model);
  expect(liveTypeMemberIds(draft, types).get("u")).toEqual(["other"]);
  draft["part"] = placed("part", "part", "u");
  delete draft["custom"];
  expect(liveTypeMemberIds(draft, types).get("u")).toEqual(["part", "other"]);
  expect(liveTypeMemberIds(model, types).get("u")).toEqual(["other"]);
});
