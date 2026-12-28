/**
 * A guest gets what the view they start in draws, and what that can't do
 * without (`play/shown.ts`). Whatever is hidden there never leaves the project.
 */
import { canonicalJson, GuestViewUnavailable, playCopy, updatePlayCopy, visibleViewLevelElements, type BimElement, type ModelState, type PlayCopy, type ViewElement } from "../src";
import { playShown, playViews } from "../src/play/shown";
import { ALL, twoLevels } from "./a13a-fixtures";

type RawCommand = Parameters<ReturnType<typeof twoLevels>["ok"]>[0];
const VIEW = "walk";
const line = (x0: number, y0: number, x1: number, y1: number) => ({ kind: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } });
const area = (x0: number, y0: number, x1: number, y1: number) => ({ kind: "area", outline: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], holes: [] });
const wall = (elementId: string, placement: object, levelId = "L1") => ({ type: "create_element", elementId, kind: "wall", levelId, size: { thicknessMm: 200, heightMm: 3000 }, placement });
const show = (props: object): RawCommand => ({ type: "set_view_properties", viewId: VIEW, props });

/** Two rooms on two levels, and a guest who came in before any of what follows. `wanted`: the view their link asks for. */
function building(wanted: string | null = VIEW) {
  const log = twoLevels("play-shown");
  log.ok({ type: "create_element", elementId: "floor", kind: "slab", levelId: "L1", size: { thicknessMm: 150 }, placement: area(0, 0, 8000, 5000) });
  log.ok(wall("front", line(0, 0, 8000, 0)));
  log.ok(wall("back", line(0, 5000, 8000, 5000)));
  log.ok(wall("secret", line(4000, 0, 4000, 5000)));
  log.ok(wall("upstairs", line(0, 0, 8000, 0), "L2"));
  log.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "front", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  log.ok({ type: "create_view", viewId: VIEW, name: "Walk", viewType: "three_d", props: { cropView: false } });
  let copy = playCopy(log.head, wanted);
  const heard: string[] = [];
  return {
    log,
    has: () => Object.keys(copy.model.elements).filter((id) => ["floor", "front", "back", "secret", "upstairs", "door"].includes(id)).sort(),
    heard,
    copy: (): PlayCopy => copy,
    /** One edit. The guest is told of it, or given another copy, and either way has what one who comes in now gets. */
    edit(command: RawCommand): "told" | "another copy" {
      const { elements, removedIds = [] } = log.ok(command, ALL);
      const ids = [...elements.map((el) => el.id), ...removedIds];
      const after = updatePlayCopy(copy, log.head, ids);
      const fresh = playCopy(log.head, wanted);
      if (after) {
        heard.push(JSON.stringify(after.change));
        expect(records(after.copy)).toEqual(records(fresh));
        expect(after.copy.leftOut).toEqual(fresh.leftOut);
      }
      copy = after?.copy ?? fresh;
      return after ? "told" : "another copy";
    },
  };
}
const records = (copy: PlayCopy) => Object.fromEntries(Object.values(copy.model.elements).map((el) => [el.id, canonicalJson({ ...el, version: 0 })]));
const view = (model: ModelState) => model.elements[VIEW] as ViewElement;

test("a missing or private start view never opens a broader view", () => {
  const b = building();
  b.edit(show({ hiddenElementIds: ["secret"] }));
  const model = b.log.head;
  expect(playCopy(model).model.elements.secret).toBeDefined();
  expect(playCopy(model, VIEW).model.elements.secret).toBeUndefined();
  b.log.ok({ type: "create_view", viewId: "guest-start", name: "Guest", viewType: "three_d", props: { cropView: false } });
  const fallback = b.log.head;
  expect(playCopy(fallback).startViewId).toBe("guest-start");
  for (const id of ["gone", "front", ""]) {
    expect(() => playCopy(model, id)).toThrow(GuestViewUnavailable);
    expect(() => playCopy(fallback, id)).toThrow(GuestViewUnavailable);
  }
  for (const change of [{ deleted: true }, { viewType: "floor_plan" }, { props: { workingFor: "avery" } }, { props: { viewTemplateId: "missing" } }]) {
    const next = { ...model, elements: { ...model.elements, [VIEW]: { ...view(model), ...change } } } as ModelState;
    expect(updatePlayCopy(playCopy(model, VIEW), next, [VIEW])).toBeNull();
    expect(() => playCopy(next, VIEW)).toThrow(GuestViewUnavailable);
  }
});

const HIDES: readonly { readonly by: string; readonly hide: readonly RawCommand[]; readonly unhide: RawCommand; readonly gone: readonly string[]; /** Not drawn, and sent for the sake of something that is. */ readonly needed?: readonly string[] }[] = [
  { by: "itself", hide: [show({ hiddenElementIds: ["secret"] })], unhide: show({ hiddenElementIds: [] }), gone: ["secret"] },
  { by: "its category", hide: [show({ hiddenCategories: ["walls"] })], unhide: show({ hiddenCategories: [] }), gone: ["back", "secret", "upstairs"], needed: ["front"] },
  { by: "its group in this view", hide: [{ type: "create_group", groupId: "g", name: "Not yet" }, { type: "assign_elements_to_group", ids: ["secret"], groupId: "g" }, show({ groupDisplay: { g: "hide" } })], unhide: show({ groupDisplay: {} }), gone: ["secret"] },
  { by: "its group everywhere", hide: [{ type: "create_group", groupId: "g", name: "Not yet" }, { type: "assign_elements_to_group", ids: ["secret"], groupId: "g" }, { type: "update_group", groupId: "g", defaultVisibility: "hide" }], unhide: { type: "update_group", groupId: "g", defaultVisibility: "show" }, gone: ["secret"] },
];

test.each(HIDES)("what a view hides by $by leaves the guests' copy, and comes back when it is shown", ({ hide, unhide, gone, needed = [] }) => {
  const b = building();
  expect(b.has()).toEqual(["back", "door", "floor", "front", "secret", "upstairs"]);
  for (const command of hide) expect(b.edit(command)).toBe("told");
  expect(b.has()).toEqual(["back", "door", "floor", "front", "secret", "upstairs"].filter((id) => !gone.includes(id)));
  expect((JSON.parse(b.heard.at(-1) ?? "") as { removed: string[] }).removed.sort()).toEqual(gone);
  // Exactly what the view draws, by the list its prints use.
  const drawn = new Set(visibleViewLevelElements(b.log.head, view(b.log.head)).map((el) => el.id as string));
  expect(b.has().filter((id) => !drawn.has(id))).toEqual(needed);
  expect(b.edit(unhide)).toBe("told");
  expect(b.has()).toHaveLength(6);
  expect((JSON.parse(b.heard.at(-1) ?? "") as { put: BimElement[] }).put.map((el) => el.id)).toEqual(expect.arrayContaining([...gone]));
});

test("a guest who had it hears that it is gone, and nothing about it after that", () => {
  const b = building();
  b.edit(show({ hiddenElementIds: ["secret"] }));
  expect(b.heard).toHaveLength(1);
  const [only] = b.heard;
  // That it is gone is all they are told: the view doesn't say what it hides either.
  expect((only?.match(/secret/g) ?? []).length).toBe(1);
  b.heard.length = 0;
  expect(b.edit({ type: "set_element_thickness", elementIds: ["secret"], thicknessMm: 300 })).toBe("told");
  expect(b.edit(show({ visualStyle: "shaded" }))).toBe("told");
  expect(b.edit(show({ hiddenElementIds: ["secret", "back"] }))).toBe("told");
  expect(b.edit({ type: "delete_elements", ids: ["secret"], policy: "refuse" })).toBe("told");
  expect(b.heard.join()).not.toContain("secret");
  expect(JSON.stringify(b.copy().model)).not.toContain("secret");
});

test("a door that is drawn brings its wall, and a wall that is drawn the hole a hidden door makes in it", () => {
  const b = building();
  b.edit(show({ hiddenElementIds: ["front"] }));
  expect(b.has()).toContain("front");
  // Hidden for the guest too, so their view still has to say so.
  expect((b.copy().model.elements[VIEW as BimElement["id"]] as ViewElement).props?.hiddenElementIds).toEqual(["front"]);
  b.edit(show({ hiddenElementIds: ["door"] }));
  expect(b.has()).toEqual(expect.arrayContaining(["front", "door"]));
  b.edit(show({ hiddenElementIds: ["door", "front"] }));
  expect(b.has()).toEqual(["back", "floor", "secret", "upstairs"]);
  // A new door that is drawn, in a wall that is hidden.
  b.edit(show({ hiddenElementIds: ["back"] }));
  expect(b.has()).not.toContain("back");
  b.edit({ type: "create_hosted", elementId: "side", kind: "opening", openingType: "door", hostId: "back", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  expect(b.has()).toContain("back");
  b.edit({ type: "delete_elements", ids: ["side"], policy: "refuse" });
  expect(b.has()).not.toContain("back");
});

test("a level or a crop box leaves out what is wholly outside it, and moving into it brings a thing in", () => {
  const oneLevel = building();
  expect(oneLevel.edit(show({ level: "Level 1" }))).toBe("another copy");
  expect(oneLevel.has()).toEqual(["back", "door", "floor", "front", "secret"]);
  const b = building();
  // From the front wall to the middle of the room. The secret wall crosses the edge of the box, so it stays.
  expect(b.edit({ type: "set_3d_crop_box", viewId: VIEW, enabled: true, box: { center: { x: 4000, y: 1000, z: 1500 }, halfSize: { x: 5000, y: 1500, z: 1700 }, rotationDeg: 0 } })).toBe("another copy");
  expect(b.has()).toEqual(["door", "floor", "front", "secret"]);
  b.heard.length = 0;
  expect(b.edit({ type: "move_elements", ids: ["back"], delta: { x: 0, y: 500 } })).toBe("told");
  expect(b.heard.join()).not.toContain("back");
  expect(b.edit({ type: "move_elements", ids: ["back"], delta: { x: 0, y: -3500 } })).toBe("told");
  expect(b.has()).toContain("back");
  expect(b.edit({ type: "move_elements", ids: ["back"], delta: { x: 0, y: 3500 } })).toBe("told");
  expect(b.has()).not.toContain("back");
});

test("work that isn't built yet in the view's phase stays behind", () => {
  const b = building();
  b.edit({ type: "create_phase", phaseId: "later", name: "Later" });
  b.edit({ type: "set_element_phases", ids: ["secret"], phaseCreated: "later" });
  expect(b.has()).not.toContain("secret");
  expect(b.edit(show({ phaseId: "later" }))).toBe("told");
  expect(b.has()).toContain("secret");
});

const GAME = { version: 1, title: "Find the lamp", bindings: { places: { door: { x: 1000, y: 1000, z: 0 } } }, roles: [{ id: "seeker", name: "Seeker", start: "door" }] };
const made = (viewId: string, props: object): RawCommand => ({ type: "create_view", viewId, name: viewId, viewType: "three_d", props: { cropView: false, ...props } });
const set = (viewId: string, props: object): RawCommand => ({ type: "set_view_properties", viewId, props });

describe("where guests start", () => {
  test("moves to the arrival view when one is saved, which leaves out what it hides, and stops when it goes", () => {
    const b = building(null);
    expect(b.copy().startViewId).toBeNull();
    expect(b.edit(made("guest-start", { hiddenElementIds: ["secret"] }))).toBe("another copy");
    expect(b.copy().startViewId).toBe("guest-start");
    expect(JSON.stringify(b.copy().model)).not.toContain("secret");
    b.log.ok({ type: "delete_view", viewId: "guest-start" }, ALL);
    expect(updatePlayCopy(b.copy(), b.log.head, ["guest-start"])).toBeNull();
    expect(() => playCopy(b.log.head)).toThrow(GuestViewUnavailable);
  });

  test.each([null, "guest-start"])("waits for the requested view without opening another one (meanwhile: %s)", (meanwhile) => {
    const b = building(null);
    if (meanwhile) b.edit(made(meanwhile, {}));
    expect(b.copy().startViewId).toBe(meanwhile);
    const asked = () => playCopy(b.log.head, "asked");
    expect(asked).toThrow(GuestViewUnavailable);
    b.log.ok(made("asked", { hiddenElementIds: ["secret"] }), ALL);
    const saved = b.log.head;
    const scoped = asked();
    expect(scoped.startViewId).toBe("asked");
    expect(JSON.stringify(scoped.model)).not.toContain("secret");
    b.log.ok({ type: "delete_view", viewId: "asked" }, ALL);
    expect(updatePlayCopy(scoped, b.log.head, ["asked"])).toBeNull();
    expect(asked).toThrow(GuestViewUnavailable);
    const restored = playCopy(saved, "asked");
    expect(restored.startViewId).toBe("asked");
    expect(JSON.stringify(restored.model)).not.toContain("secret");
  });

  test("stays when a view that isn't theirs is saved", () => {
    const b = building();
    expect(b.edit(made("guest-start", { hiddenElementIds: ["back"] }))).toBe("told");
    expect(b.heard.join()).not.toContain("guest-start");
    expect(b.has()).toContain("back");
  });
});

describe("a game saved on another view", () => {
  /** Guests start where neither the secret wall nor the upstairs one is shown. Game B shows the first, and game C neither. */
  function games() {
    const b = building();
    b.edit(show({ hiddenElementIds: ["secret", "upstairs"] }));
    expect(b.edit(made("b", { hiddenElementIds: ["upstairs", "back"], walkGame: GAME }))).toBe("another copy");
    b.edit(made("c", { hiddenElementIds: ["secret", "upstairs"], walkGame: GAME }));
    b.heard.length = 0;
    return b;
  }
  const draws = (b: ReturnType<typeof building>, id: string) => {
    const { model } = b.copy();
    const shows = playShown(model, playViews(model.elements, id).slice(0, 1), new Map());
    return b.has().filter((one) => shows.sent(model.elements[one as BimElement["id"]] as BimElement));
  };

  test("brings what its view shows, which is drawn in that view alone", () => {
    const b = games();
    expect(b.has()).toEqual(["back", "door", "floor", "front", "secret"]);
    expect(draws(b, VIEW)).toEqual(["back", "door", "floor", "front"]);
    expect(draws(b, "b")).toEqual(["door", "floor", "front", "secret"]);
    expect(draws(b, "c")).toEqual(["back", "door", "floor", "front"]);
    // Each view says for itself what it hides of the things that were sent, and says nothing of the others.
    const hides = (id: string) => (b.copy().model.elements[id as BimElement["id"]] as ViewElement).props?.hiddenElementIds;
    expect([hides(VIEW), hides("b"), hides("c")]).toEqual([["secret"], ["back"], ["secret"]]);
  });

  test("changes nothing for what no view shows: guests never hear of it", () => {
    const b = games();
    expect(b.edit({ type: "set_element_thickness", elementIds: ["upstairs"], thicknessMm: 300 })).toBe("told");
    expect(b.edit(set("b", { visualStyle: "shaded" }))).toBe("told");
    expect(b.heard.join()).not.toContain("upstairs");
    expect(JSON.stringify(b.copy().model)).not.toContain("upstairs");
  });

  test("shows or hides something: guests who are in hear of that alone", () => {
    const b = games();
    expect(b.edit(set("b", { hiddenElementIds: ["back"] }))).toBe("told");
    expect(b.has()).toContain("upstairs");
    // Now that they have it, the views that hide it say so.
    expect(draws(b, VIEW)).not.toContain("upstairs");
    expect(b.edit(set("b", { hiddenElementIds: ["back", "upstairs", "secret"] }))).toBe("told");
    expect(b.has()).toEqual(["back", "door", "floor", "front"]);
    expect(JSON.stringify(b.copy().model)).not.toContain("upstairs");
    expect(b.edit(set("b", { hiddenElementIds: [], hiddenCategories: ["walls"] }))).toBe("told");
    expect(b.has()).toEqual(["back", "door", "floor", "front"]);
  });

  test("reaches guests who are in when it is saved, and takes its things along when it goes", () => {
    const b = games();
    expect(b.edit(set("b", { walkGame: null }))).toBe("another copy");
    expect(b.has()).toEqual(["back", "door", "floor", "front"]);
    expect(b.copy().model.elements["b" as BimElement["id"]]).toBeUndefined();
    expect(b.edit(set("b", { walkGame: GAME }))).toBe("another copy");
    expect(b.has()).toContain("secret");
    expect(b.edit({ type: "delete_view", viewId: "b" })).toBe("another copy");
    expect(JSON.stringify(b.copy().model)).not.toContain("secret");
  });

  test("that is somebody's own working view stays theirs, with all it shows", () => {
    const b = games();
    const { elements } = b.log.head;
    const mine = elements["b" as BimElement["id"]] as ViewElement;
    const own = playCopy({ ...b.log.head, elements: { ...elements, b: { ...mine, props: { ...mine.props, workingFor: "avery" } } } } as ModelState, VIEW);
    expect(JSON.stringify(own.model)).not.toContain("secret");
  });
});

test("whoever walks in a cropped view can turn round: what is behind its camera is there", () => {
  const b = building();
  b.edit({ type: "set_3d_crop_box", viewId: VIEW, enabled: true, box: { center: { x: 4000, y: 2500, z: 1500 }, halfSize: { x: 3000, y: 2000, z: 1700 }, rotationDeg: 0 } });
  b.edit({ type: "set_3d_view_camera", viewId: VIEW, camera: { eye: { x: 4500, y: 2500, z: 1600 }, target: { x: 7500, y: 2500, z: 1600 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 3000 } });
  expect(b.has()).toContain("secret");
});

test("games whose views draw the same things are asked about once, wherever each looks from", () => {
  const b = building();
  for (let i = 0; i < 3; i++) {
    b.edit(made(`game-${i}`, { walkGame: GAME, hiddenElementIds: ["secret"] }));
    b.edit({ type: "set_3d_view_camera", viewId: `game-${i}`, camera: { eye: { x: i, y: 0, z: 1600 }, target: { x: 7500, y: 2500, z: 1600 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 60, orthoHeightMm: 3000 } });
  }
  expect(playViews(b.log.head.elements, VIEW).map(({ look }) => look)).toHaveLength(4);
  expect(new Set(playViews(b.log.head.elements, VIEW).map(({ look }) => look)).size).toBe(2);
});

test("guest halftones include only transmitted elements", () => {
  const b = building();
  b.edit(show({ hiddenElementIds: ["secret"], halftoneElementIds: ["front", "secret"] }));
  expect(b.has()).not.toContain("secret");
  expect((b.copy().model.elements[VIEW as BimElement["id"]] as ViewElement).props?.halftoneElementIds).toEqual(["front"]);
});
