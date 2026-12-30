/**
 * @jest-environment node
 *
 * The structural graphics profile's lettering and note layout: a whole number stays with its fraction, vertical
 * dimension text runs along its line, and an elevation datum's ink is not
 * read as structure. A view without the profile is unchanged.
 */
import { asElementId, buildViewScene, DEFAULT_SETTINGS, executeCommand, layoutNote, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Primitive, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FEATURES: string[] = Object.values(PROTOCOL_FEATURES);
const p = (x: number, y: number) => ({ x: units.in(x), y: units.in(y) });
const MM = 25.4;
const EMPTY: ModelState = { modelId: "sl", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function drawn(profiled: boolean, draw: (ctx: ScriptContext, view: string) => void): Promise<ModelState> {
  const script = defineScript({
    kind: "layout",
    reads: {},
    parameters: {},
    run(ctx) {
      draw(ctx, drafting.view(ctx, { id: "v", name: "Detail", scale: 16, discipline: "structure", ...(profiled ? {} : { graphicsProfile: null }) }));
    },
  });
  const output = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sl" });
  if (output.kind !== "edits") throw new Error(`expected edits, got ${output.kind}`);
  return output.batches.reduce<ModelState>((m, c) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c as Command));
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, EMPTY);
}

type Text = Extract<Primitive, { kind: "text" }>;
const texts = (m: ModelState) => buildViewScene(m, asElementId("v")).scene.primitives.filter((q): q is Text => q.kind === "text");
const notes = (m: ModelState) => Object.values(m.elements).filter((e): e is DrawingItem => e.kind === "drawing_item" && e.shape === "text" && !!e.note);

const printed = (text: string, width: number, keepMeasures: boolean) => layoutNote([{ runs: [{ text }] }], { width, height: null, size: 2.4, keepMeasures }).lines.map((l) => l.pieces.map((q) => q.text).join(""));

describe("a whole number and its fraction", () => {
  const TEXT = '12" CMU WALL (ACTUAL 11 5/8"), 8" COURSES';
  it("stay on one line only when asked, and lose nothing", () => {
    expect(printed(TEXT, 48, false).some((l) => l.startsWith("5/8"))).toBe(true);
    expect(printed(TEXT, 48, true).some((l) => l.startsWith("11 5/8"))).toBe(true);
    expect(printed(TEXT, 48, true).join("")).toBe(TEXT);
  });
  it("wraps as before when the two can't fit one line", () => {
    expect(printed(TEXT, 8, true)).toEqual(printed(TEXT, 8, false));
  });
});

describe("vertical dimension lettering", () => {
  const draw = (reversed: boolean, x: number) => (ctx: ScriptContext, view: string) => {
    const ends = reversed ? [p(0, 24), p(0, 0)] : [p(0, 0), p(0, 24)];
    drafting.dimension(ctx, { view, from: ends[0]!, to: ends[1]!, offset: units.in(x), direction: "vertical" });
  };
  it.each([[false, 0.4], [true, 0.4], [false, -0.4], [true, -0.4]])("reads from the right of the sheet (reversed %s, offset %s)", async (reversed, x) => {
    const [label] = texts(await drawn(true, draw(reversed, x)));
    expect(label!.rotate).toBeCloseTo(-90);
  });
  it("stays level on a view without the profile", async () => {
    const [label] = texts(await drawn(false, draw(false, 0.4)));
    expect(label!.rotate).toBeUndefined();
  });
});

describe("notes on a profiled view", () => {
  it("starts a placed landing at the words, not at the far edge of a wide box", async () => {
    const landing = async (profiled: boolean) => {
      const m = await drawn(profiled, (ctx, view) => {
        drafting.note(ctx, { view, at: p(-40, 4), width: units.mm(80), text: "CAP", leaders: [{ to: p(0, 0), elbow: p(-6, 2), arrow: "filled_arrow" }] });
      });
      const lines = buildViewScene(m, asElementId("v")).scene.primitives.filter((q) => q.kind === "line" && q.noteId !== undefined) as Array<Extract<Primitive, { kind: "line" }>>;
      return lines[0]!.a.x;
    };
    // The box is 80 mm wide on paper and the word a few millimetres: the landing moves most of that way back.
    expect((await landing(false)) - (await landing(true))).toBeGreaterThan(45);
  });

  it("puts a note on its target's side when an elevation datum stands far off to one side", async () => {
    const m = await drawn(true, (ctx, view) => {
      drafting.region(ctx, { view, rect: { at: p(-12, -24), width: units.in(24), height: units.in(24) }, hatch: "concrete" });
      drafting.elevationMarker(ctx, { view, at: p(80, 0), label: "T.O. PIER", elevation: units.ft(100), side: "right", lineLength: units.in(8) });
      drafting.note(ctx, { view, id: "n", at: p(-40, 4), text: "RIGHT FACE", leaders: [{ to: p(11, -12) }] });
      drafting.fitCrop(ctx, view, { margin: units.mm(55) });
      drafting.applyComposition(ctx, drafting.composeNotes(ctx, { view }));
    });
    expect(notes(m).find((n) => n.id === "n")!.points[0]!.x).toBeGreaterThan(12 * MM);
  });
});
