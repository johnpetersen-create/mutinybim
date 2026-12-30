/**
 * @jest-environment node
 *
 * How the structural graphics profile composes notes: each on the side of what it points at, no leader crossing another,
 * every leader turning once off a level landing, and no note over the cut work. Two different details, so the rules are
 * held as rules and not as one drawing's positions.
 */
import { asElementId, buildViewScene, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Primitive, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FEATURES: string[] = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
/** Model millimetres of an authored inch. */
const MM = 25.4;
const EMPTY: ModelState = { modelId: "sc", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
type Pt = { x: number; y: number };

function run(m: ModelState, command: unknown): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

interface Note {
  readonly text: string;
  readonly at: [number, number];
  readonly tip: [number, number];
}
interface Detail {
  readonly draw: (ctx: ScriptContext, view: string) => void;
  /** The middle of the cut work, model inches, and its outline rectangles. */
  readonly solids: readonly [number, number, number, number][];
  readonly notes: readonly Note[];
}

const box = (ctx: ScriptContext, view: string, [x0, y0, x1, y1]: readonly [number, number, number, number]) =>
  drafting.region(ctx, { view, points: [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)], hatch: "concrete" });
const ground = (ctx: ScriptContext, view: string, x0: number, x1: number, top: number) => {
  drafting.region(ctx, { view, points: [p(x0, -30), p(x1, -30), p(x1, top), p(x0, top)], hatch: "earth" });
  drafting.line(ctx, { view, from: p(x0, top), to: p(x1, top), style: "struct.finished-grade" });
};

const PIER: Detail = {
  solids: [[-12, -30, 12, 0]],
  draw: (ctx, view) => {
    box(ctx, view, [-12, -30, 12, 0]);
    for (const x of [-4, 4]) drafting.line(ctx, { view, from: p(x, 0), to: p(x, 22), style: "struct.primary-member" });
    ground(ctx, view, -30, -12, -12);
  },
  notes: [
    { text: "BASE PLATE", at: [8, 8], tip: [8, -1] },
    { text: "GROUT BED", at: [6, 5], tip: [6, -2] },
    { text: "ANCHOR RODS, HEADED", at: [8, 6], tip: [7, -14] },
    { text: "W8x31 COLUMN", at: [-18, 10], tip: [-4, 12] },
    { text: "CONCRETE PIER", at: [-20, -6], tip: [-10, -24] },
    { text: "FINISHED GRADE", at: [2, -26], tip: [-24, -12] },
  ],
};

const WALL: Detail = {
  solids: [[-18, -40, 18, -28], [-5, -28, 5, 20]],
  draw: (ctx, view) => {
    for (const s of WALL.solids) box(ctx, view, s);
    ground(ctx, view, 5, 36, 0);
    ground(ctx, view, -36, -5, -16);
  },
  notes: [
    { text: "VERTICAL BARS", at: [-10, 14], tip: [-2.5, 6] },
    { text: "CONTINUOUS BARS", at: [-8, 12], tip: [-12, -35] },
    { text: "CONCRETE WALL", at: [-6, 10], tip: [-5, 12] },
    { text: "STRIP FOOTING", at: [-4, 8], tip: [-15, -31] },
    { text: "FINISHED GRADE", at: [-20, 2], tip: [22, 0] },
    { text: "INTERIOR GRADE", at: [-18, 0], tip: [-24, -16] },
  ],
};

async function composed(detail: Detail, profiled = true): Promise<ModelState> {
  const script = defineScript({
    kind: "layout",
    reads: {},
    parameters: {},
    run(ctx) {
      const view = drafting.view(ctx, { id: "v", name: "Detail", scale: 16, discipline: "structure", ...(profiled ? {} : { graphicsProfile: null }) });
      detail.draw(ctx, view);
      for (const n of detail.notes) drafting.note(ctx, { view, at: p(...n.at), width: units.in(1.6), text: n.text, leaders: [{ to: p(...n.tip), arrow: "filled_arrow" }] });
      if (profiled) {
        drafting.fitCrop(ctx, view, { margin: units.in(26) });
        drafting.applyComposition(ctx, drafting.composeNotes(ctx, { view }));
      }
      drafting.fitCrop(ctx, view, { margin: units.in(2) });
    },
  });
  const output = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sc" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  return output.batches.reduce<ModelState>(run, EMPTY);
}

type Line = Extract<Primitive, { kind: "line" }>;
const noteItems = (m: ModelState) => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.shape === "text");

/** Each note's leader, as drawn: its line segments in paper mm. */
function leaders(m: ModelState): { item: DrawingItem; path: Line[] }[] {
  const prims = buildViewScene(m, asElementId("v")).scene.primitives;
  return noteItems(m).map((item) => ({ item, path: prims.filter((q): q is Line => q.kind === "line" && q.noteId === item.id) }));
}

function turns(path: readonly Line[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < path.length; i++) {
    const angle = (l: Line) => Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x);
    const d = Math.abs(angle(path[i] as Line) - angle(path[i - 1] as Line));
    out.push((Math.min(d, 2 * Math.PI - d) * 180) / Math.PI);
  }
  return out;
}

/** The words of a note item, matched to what was typed. */
const wordsOf = (item: DrawingItem, detail: Detail): Note => detail.notes.find((n) => JSON.stringify(item.note).includes(n.text))!;

const side = (a: Pt, b: Pt, c: Pt) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const cross = (s: Line, t: Line) => side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < 0 && side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < 0;

describe.each([["a base plate on a pier", PIER], ["a wall on a strip footing", WALL]] as const)("composed notes on %s", (_name, detail) => {
  let model: ModelState;
  beforeAll(async () => {
    model = await composed(detail);
  });

  it("turns every leader once, off a level landing", () => {
    for (const { item, path } of leaders(model)) {
      expect([wordsOf(item, detail).text, path.length]).toEqual([wordsOf(item, detail).text, 2]);
      expect(Math.abs((path[0] as Line).a.y - (path[0] as Line).b.y)).toBeLessThan(1e-6);
      expect(turns(path)[0]).toBeGreaterThanOrEqual(15);
    }
  });

  it("crosses no leaders", () => {
    const all = leaders(model);
    for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) for (const s of a.path) for (const t of b.path) expect([wordsOf(a.item, detail).text, wordsOf(b.item, detail).text, cross(s, t)]).toEqual([wordsOf(a.item, detail).text, wordsOf(b.item, detail).text, false]);
  });

  it("puts each note beside the cut work, on the side of what it points at", () => {
    const left = Math.min(...detail.solids.map((s) => s[0]));
    const right = Math.max(...detail.solids.map((s) => s[2]));
    const middle = (left + right) / 2;
    for (const item of noteItems(model)) {
      const { tip, text } = wordsOf(item, detail);
      const at = item.points[0]!;
      if (tip[0] < middle) expect([text, at.x < left * MM]).toEqual([text, true]);
      else expect([text, at.x > right * MM]).toEqual([text, true]);
    }
  });
});

it("leaves a view without the profile with its notes where they were typed, leaders straight when level", async () => {
  const m = await composed({ solids: [], draw: () => {}, notes: [{ text: "LEVEL", at: [10, 0], tip: [-10, -0.2] }] }, false);
  expect(noteItems(m)[0]!.points[0]).toEqual({ x: 10 * MM, y: 0 });
});
