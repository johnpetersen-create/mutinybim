/** @jest-environment node */
// A plan prints a room's name and number on two lines, on one, or only one of them (#426).
import { commandSchema, buildViewScene, canonicalJson, planAutoPartMarks, spaceLabelLines, type Command, type RoomLabelFormat } from "../src";
import { K15Model } from "./k15-fixtures";

const rect = (x: number, w = 5000) => [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: 4000 }, { x, y: 4000 }];
const crop = { min: { x: -500, y: -500 }, max: { x: 21000, y: 4500 } };
function site(props: object = {}) {
  const m = new K15Model();
  m.ok({ type: "create_space", spaces: [
    { spaceId: "s1", levelId: "lvl-1", number: "101", name: "Office", outline: rect(0) },
    { spaceId: "s2", levelId: "lvl-1", number: "", name: "Hall", outline: rect(5000) },
    { spaceId: "s3", levelId: "lvl-1", number: "103", name: "Store", outline: rect(10000) },
  ] } as Command);
  for (const [viewId, discipline] of [["a", "architecture"], ["m", "mechanical"]] as const) m.ok({ type: "create_view", viewId, name: viewId, viewType: "floor_plan", crop, props: { level: "lvl-1", scale: 100, discipline, ...props } } as Command);
  return m;
}
const format = (roomLabelFormat: RoomLabelFormat, viewId = "a"): Command => ({ type: "set_view_properties", viewId, props: { roomLabelFormat } }) as Command;
const scene = (m: K15Model, viewId = "a") => buildViewScene(m.head, viewId, []).scene.primitives;
const texts = (m: K15Model, viewId = "a") => scene(m, viewId).flatMap((p) => (p.kind === "text" ? [p] : []));
const words = (m: K15Model, viewId = "a") => texts(m, viewId).map((t) => t.text).sort();

it.each<[RoomLabelFormat, string[]]>([
  ["two_lines", ["101", "103", "HALL", "OFFICE", "STORE"]],
  ["one_line", ["HALL", "OFFICE 101", "STORE 103"]],
  ["name_only", ["HALL", "OFFICE", "STORE"]],
  // Hall has no number, and its name is not printed in its place.
  ["number_only", ["101", "103"]],
])("%s prints %j in its view only", (f, want) => {
  const m = site();
  const before = scene(m);
  const mechanical = scene(m, "m");
  const rooms = canonicalJson(["s1", "s2", "s3"].map((id) => m.head.elements[id]));
  m.ok(format(f));
  expect(words(m)).toEqual(want);
  expect(scene(m, "m")).toEqual(mechanical);
  expect(canonicalJson(["s1", "s2", "s3"].map((id) => m.head.elements[id]))).toBe(rooms);
  if (f === "two_lines") expect(scene(m)).toEqual(before);
});

it("puts the one line where the middle of the two was, on a plan turned any way", () => {
  for (const turn of [{}, { orientation: "working_angle", workingAngleDeg: 30 }]) {
    const m = site(turn);
    const middle = (want: string[]) => {
      const at = want.map((w) => texts(m).find((t) => t.text === w)?.at ?? { x: NaN, y: NaN });
      return { x: at.reduce((s, p) => s + p.x, 0) / at.length, y: at.reduce((s, p) => s + p.y, 0) / at.length };
    };
    const two = middle(["OFFICE", "101"]);
    m.ok(format("one_line"));
    const one = middle(["OFFICE 101"]);
    expect(one.x).toBeCloseTo(two.x, 6);
    expect(one.y).toBeCloseTo(two.y, 6);
  }
});

it("picks and keeps clear of the words that print", () => {
  const m = site();
  m.ok(format("one_line"));
  const hits = (id: string) => {
    const view = m.head.elements.a;
    if (view?.kind !== "view") throw new Error("no view");
    return planAutoPartMarks(m.head, view, buildViewScene(m.head, "a", []).frame).find((h) => h.partId === id);
  };
  const one = hits("s1");
  expect(one?.text).toBe("OFFICE 101");
  m.ok(format("two_lines"));
  const two = hits("s1");
  expect((one?.box.max.x ?? 0) - (one?.box.min.x ?? 0)).toBeGreaterThan((two?.box.max.x ?? 0) - (two?.box.min.x ?? 0));
  expect((one?.box.max.y ?? 0) - (one?.box.min.y ?? 0)).toBeLessThan((two?.box.max.y ?? 0) - (two?.box.min.y ?? 0));
  m.ok(format("number_only"));
  expect(hits("s2")).toBeUndefined();
});

it("leaves out a blank name or number, and a room with neither", () => {
  const lines = (name: string, number: string, f?: RoomLabelFormat) => spaceLabelLines(site().head, { name, number }, { x: 0, y: 0 }, 100, 0, f).map((l) => l.text);
  expect(lines("Office", "101")).toEqual(["OFFICE", "101"]);
  expect(lines(" ", "101", "one_line")).toEqual(["101"]);
  expect(lines("Office", "", "one_line")).toEqual(["OFFICE"]);
  expect(lines("", "", "one_line")).toEqual([]);
  expect(lines("", "101", "name_only")).toEqual([]);
});

it("a placed tag keeps its own format", () => {
  const m = site();
  m.ok({ type: "add_drawing_item", itemId: "t", ownerId: "a", shape: "tag", points: [{ x: 2500, y: 3500 }], tag: { elementId: "s1", template: "auto", leader: false } } as Command);
  const tag = () => texts(m).filter((t) => /OFFICE|101/.test(t.text)).map((t) => t.text);
  const before = tag();
  m.ok(format("number_only"));
  expect(tag()).toEqual(before);
});

it("saves, reopens, undoes and comes from a view template", () => {
  const m = site();
  const made = m.ok(format("one_line"));
  const reopened = JSON.parse(canonicalJson(m.head)) as typeof m.head;
  expect(buildViewScene(reopened, "a", []).scene.primitives).toEqual(scene(m));
  m.ok({ type: "undo", revision: made.revision });
  expect(words(m)).toContain("101");
  m.ok({ type: "create_view_template", viewTemplateId: "tpl", name: "One line", props: { roomLabelFormat: "one_line" }, locks: ["annotations"] } as Command);
  m.ok({ type: "set_view_properties", viewId: "a", props: { viewTemplateId: "tpl" } } as Command);
  expect(words(m)).toContain("OFFICE 101");
  expect(words(m, "m")).toContain("101");
});

it("refuses a format it doesn't know, and an older server that can't keep one", () => {
  const m = site();
  // The schema every command is read through, wherever it comes in.
  expect(commandSchema.safeParse(format("one_line")).success).toBe(true);
  expect(commandSchema.safeParse(format("sideways" as RoomLabelFormat)).success).toBe(false);
  expect(m.refused(format("one_line"), (f) => f !== "views:room_label_format")).toMatch(/older version/);
});

it("matches the printed baselines for an architectural room as well as a space", () => {
  const m = site();
  m.ok(commandSchema.parse({ type: "add_architecture", levelId: "lvl-1", rooms: [{ roomId: "r1", name: "Lobby", number: "104", outline: rect(15000) }] }));
  const hit = () => {
    const view = m.head.elements.a;
    if (view?.kind !== "view") throw new Error("no view");
    const mark = planAutoPartMarks(m.head, view, buildViewScene(m.head, "a", []).frame).find((h) => h.partId === "r1");
    if (!mark) throw new Error("missing room label");
    return { text: mark.text, width: mark.box.max.x - mark.box.min.x, height: mark.box.max.y - mark.box.min.y };
  };
  const two = hit();
  m.ok(format("two_lines"));
  expect(hit()).toEqual(two);
  m.ok(format("one_line"));
  const one = hit();
  expect(one.text).toBe("LOBBY 104");
  expect(one.width).toBeGreaterThan(two.width);
  expect(one.height).toBeLessThan(two.height);
  m.ok(format("number_only"));
  expect(hit().text).toBe("104");
});
