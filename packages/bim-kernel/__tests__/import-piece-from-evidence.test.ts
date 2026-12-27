/**
 * @jest-environment node
 *
 * `solidFromPiece` says in words why a piece isn't a solid a part keeps. A piece with no outline is one of those: it
 * must be answered like any other, not throw. (The IFC reader already leaves such outlines out.)
 */
import { PIECE_NOT_PRISM, solidFromPiece } from "../src/import/piece-evidence";
import type { ImportPiece, ImportPoint } from "../src/import/types";

const P = (x: number, y: number, z: number): ImportPoint => ({ x, y, z });
const same = (p: ImportPoint) => p;
const square = [P(0, 0, 0), P(100, 0, 0), P(100, 50, 0), P(0, 50, 0)];
const pushed = (base: readonly ImportPoint[], boxEvidence: "extrusion" | "circle" = "extrusion"): ImportPiece => ({
  extrusions: [{ base, along: P(0, 0, 300), ...(boxEvidence === "circle" ? { circle: { centre: P(0, 0, 0), radius: 10 } } : {}) }],
  boxEvidence,
  unread: null,
});

describe("a piece read as one solid", () => {
  it.each(["extrusion", "circle"] as const)("says a pushed %s with no outline isn't a prism", (evidence) => {
    expect(solidFromPiece(pushed([], evidence), same)).toBe(PIECE_NOT_PRISM);
  });

  it("says faces with no corners aren't a prism", () => {
    const piece: ImportPiece = { extrusions: [], boxEvidence: { faces: [[], [], [], [], []] }, unread: null };
    expect(solidFromPiece(piece, same)).toBe(PIECE_NOT_PRISM);
  });

  it("still reads a box pushed up or down, from the end its axis starts at", () => {
    const up = solidFromPiece(pushed(square), same);
    expect(up).toMatchObject({ kind: "prism", origin: P(0, 0, 0), axis: P(0, 0, 1), length: 300 });
    const down = solidFromPiece({ ...pushed(square), extrusions: [{ base: square, along: P(0, 0, -300) }] }, same);
    expect(down).toMatchObject({ kind: "prism", origin: P(0, 0, -300), length: 300 });
  });
});
