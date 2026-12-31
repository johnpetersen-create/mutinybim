/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  STANDARD_SHEET_CAP_RATIO,
  builtinPartType,
  drawPartSymbol,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartInstance,
  type Revision,
  type SymbolPrimitive,
  type Vec2,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ELECTRICAL_PLAN_SYMBOLS } from "../src/annotation/electrical-symbols";

installFirstPartyAddOns();

/** Plan scale used by the drawing calls below: 1 paper mm = 96 model mm (1/8" = 1'-0"). */
const SCALE = 96;
const AT: Vec2 = { x: 5000, y: 5000 };

function runCmds(m: ModelState, cmds: readonly Command[]): ModelState {
  let cur = m;
  return withUpgradePolicy(() => true, () => {
    for (const c of cmds) {
      const r = executeCommand(cur, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      cur = { ...r.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

interface Drawn {
  readonly lines: Array<{ a: Vec2; b: Vec2 }>;
  readonly texts: Array<{ text: string; at: Vec2; size: number; rotationDeg?: number; anchor?: string; mask?: boolean }>;
}

function drawSwitch(typeId: string, rotationDeg: number, symbol?: readonly SymbolPrimitive[], symbolScale = 1): Drawn {
  const definition = builtinPartType(typeId)!.definition;
  const model = runCmds({ modelId: "switch-symbols", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 },
    { type: "place_part", partId: "sw", typeId, partType: symbol ? { ...definition, symbol: [...symbol] } : definition, levelId: "lvl-1", position: AT, offsetMm: 1219.2, rotationDeg },
  ]);
  const part = model.elements["sw"] as PartInstance;
  const drawn: Drawn = { lines: [], texts: [] };
  drawPartSymbol(
    model,
    part,
    (a, b) => drawn.lines.push({ a, b }),
    (at, text, size, anchor, style) => drawn.texts.push({ text, at, size, anchor: anchor ?? "middle", mask: style?.mask === true, ...(style?.rotationDeg ? { rotationDeg: style.rotationDeg } : {}) }),
    null,
    "medium",
    { scale: SCALE, symbolScale, showMark: false },
  );
  return drawn;
}

/** A text's glyph centre in world space, reversing the 0.35em local -y baseline shift. */
function glyphCentre(t: { at: Vec2; size: number; rotationDeg?: number }): Vec2 {
  const rad = ((t.rotationDeg ?? 0) * Math.PI) / 180;
  const shift = t.size * 0.35 * SCALE;
  return { x: t.at.x - Math.sin(rad) * shift, y: t.at.y + Math.cos(rad) * shift };
}
const near = (p: Vec2, q: Vec2, tol = 1e-6): boolean => Math.hypot(p.x - q.x, p.y - q.y) < tol;

const WALL_SWITCHES = ["builtin:switch-single-pole@1", "builtin:switch-three-way@1", "builtin:switch-four-way@1", "builtin:switch-dimmer@1"] as const;

describe("wall switch plan symbols (#831)", () => {
  it("every wall switch carries a perpendicular stem from the wall face that rotates with the part, not with the screen", () => {
    for (const id of WALL_SWITCHES) {
      const def = builtinPartType(id)!.definition;
      expect(def.hosting).toBe("wall_face");
      const stem = (def.symbol ?? []).find((s): s is Extract<SymbolPrimitive, { kind: "line" }> => s.kind === "line" && s.from[0] === 0 && s.from[1] === 0);
      expect(stem).toBeDefined();
      expect(stem!.upright).toBeFalsy();
      expect(stem!.to[0]).toBe(0);
      const toY = stem!.to[1];
      if (typeof toY !== "number") throw new Error(`${id}: the stem length should be a fixed paper length`);
      expect(toY).toBeGreaterThan(1);

      const stemLen = toY * SCALE;
      for (const rot of [0, 90, 180, 270]) {
        const drawn = drawSwitch(id, rot);
        const drawnStem = drawn.lines.find((l) => near(l.a, AT));
        expect(drawnStem).toBeDefined();
        const r = (rot * Math.PI) / 180;
        // Local +y (into the room, away from the host wall) turned by the part's rotation.
        const expected = { x: AT.x - Math.sin(r) * stemLen, y: AT.y + Math.cos(r) * stemLen };
        expect(drawnStem!.b.x).toBeCloseTo(expected.x, 3);
        expect(drawnStem!.b.y).toBeCloseTo(expected.y, 3);
      }
    }
  });

  it("rotates S, slash, and modifier as one unit with the part while placing dimmer D superscript and 3-way 3 subscript", () => {
    for (const rot of [0, 90, 180, 270]) {
      const r = (rot * Math.PI) / 180;
      const localUp = { x: -Math.sin(r), y: Math.cos(r) };

      const dim = drawSwitch("builtin:switch-dimmer@1", rot);
      const s = dim.texts.find((t) => t.text === "S")!;
      const d = dim.texts.find((t) => t.text === "D")!;
      expect(s).toBeDefined();
      expect(d).toBeDefined();
      // Both S and D rotate with the part (0 omits rotationDeg; non-zero carries rot).
      expect(s.rotationDeg ?? 0).toBe(rot);
      expect(d.rotationDeg ?? 0).toBe(rot);
      // In the switch's local frame, D's centre is +0.85 paper mm above S's centre (superscript).
      const cs = glyphCentre(s);
      const cd = glyphCentre(d);
      const alongLocalY = (cd.x - cs.x) * localUp.x + (cd.y - cs.y) * localUp.y;
      expect(alongLocalY).toBeCloseTo(0.85 * SCALE, 3);
      if (rot === 0) {
        expect(d.at.y).toBeGreaterThan(cs.y);
      }

      const three = drawSwitch("builtin:switch-three-way@1", rot);
      const s3 = three.texts.find((t) => t.text === "S")!;
      const t3 = three.texts.find((t) => t.text === "3")!;
      expect(s3.rotationDeg ?? 0).toBe(rot);
      expect(t3.rotationDeg ?? 0).toBe(rot);
      const cs3 = glyphCentre(s3);
      const ct3 = glyphCentre(t3);
      const threeAlongLocalY = (ct3.x - cs3.x) * localUp.x + (ct3.y - cs3.y) * localUp.y;
      expect(threeAlongLocalY).toBeCloseTo(-0.75 * SCALE, 3);
    }
  });

  // Standard PDF Helvetica advance widths per 1000 em. Measure in the
  // lettering frame so a switch on a diagonal wall has the same clearance.
  for (const source of ["wall", "plan"] as const) {
    it.each([0.5, 1, 3])(`keeps the ${source} dimmer D and its linework mask clear of S at %sx`, (symbolScale) => {
      const plan = ELECTRICAL_PLAN_SYMBOLS.find((d) => d.id === "electrical.plan_switch_dimmer")!;
      for (const rotation of [0, 45, 90, 180, 270]) {
        const { texts } = drawSwitch("builtin:switch-dimmer@1", rotation, source === "plan" ? plan.primitives : undefined, symbolScale);
        const s = texts.find((t) => t.text === "S")!;
        const d = texts.find((t) => t.text === "D")!;
        expect(s.size).toBeCloseTo(2.5 * symbolScale);
        expect(d.size).toBeCloseTo(1.4 * symbolScale);
        const rad = ((s.rotationDeg ?? 0) * Math.PI) / 180;
        const dx = ((d.at.x - s.at.x) * Math.cos(rad) + (d.at.y - s.at.y) * Math.sin(rad)) / SCALE;
        const sEdge = 0.667 * s.size / STANDARD_SHEET_CAP_RATIO / 2;
        const dWidth = 0.722 * d.size / STANDARD_SHEET_CAP_RATIO;
        // Upright labels mirror to an end anchor on a left-facing wall.
        const start = dx - (d.anchor === "middle" ? dWidth / 2 : d.anchor === "end" ? dWidth : 0);
        const dEdge = Math.max(start, -start - dWidth);
        const maskPadding = Math.max(0.45, d.size * 0.22);
        expect(dEdge - maskPadding).toBeGreaterThan(sEdge);
        expect(d.mask).toBe(true);
        expect(s.mask).toBe(true);
      }
    });
  }

  it("the plan dimmer symbol offered to scripts puts its D above the S too", () => {
    const dimmer = ELECTRICAL_PLAN_SYMBOLS.find((d) => d.id === "electrical.plan_switch_dimmer")!;
    const d = dimmer.primitives.find((p) => p.kind === "text" && p.text === "D");
    expect(d && d.kind === "text" && d.uprightOffset?.[1]).toBeGreaterThan(0);
    const threeWay = ELECTRICAL_PLAN_SYMBOLS.find((d) => d.id === "electrical.plan_switch_3way")!;
    const three = threeWay.primitives.find((p) => p.kind === "text" && p.text === "3");
    expect(three && three.kind === "text" && three.uprightOffset?.[1]).toBeLessThan(0);
  });
});
