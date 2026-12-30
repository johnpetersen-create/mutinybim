import { emForCapHeight, textWidth, type OneLineItem, type Vec2 } from "@permitzip/bim-kernel";

export type Align = "start" | "middle" | "end";
type Fill = "solid" | "black" | "mask";
type Weight = "thin" | "medium" | "wide" | "heavy";
export type Direction = "r" | "l" | "u" | "d";
type Points = readonly (readonly [x: number, y: number])[];

export interface Look {
  readonly closed?: boolean;
  readonly dashed?: boolean;
  readonly fill?: Fill;
  readonly weight?: Weight;
}
const HEADING: Readonly<Record<Direction, readonly [cos: number, sin: number]>> = { r: [1, 0], l: [-1, 0], u: [0, 1], d: [0, -1] };

/**
 * Draws in symbol units. Symbols below are drawn on a grid where a valve body is 16 wide; `unit` is what one step of
 * that grid prints as, in millimetres, so one number scales every symbol and its lettering together.
 */
export class PidPen {
  /** Pipes and signals, which every symbol covers. */
  readonly under: OneLineItem[] = [];
  readonly over: OneLineItem[] = [];
  /** The record the next items belong to: what a click on them selects. */
  owner = "";

  constructor(readonly unit: number) {}

  polyline(points: readonly Vec2[], look: Look = {}, to: OneLineItem[] = this.over): void {
    const { weight = "medium", ...rest } = look;
    to.push({ shape: "polyline", points, weight, nodeId: this.owner, ...rest });
  }

  circle(center: Vec2, radius: number, look: Omit<Look, "closed"> = {}): void {
    const { weight = "medium", ...rest } = look;
    this.over.push({ shape: "circle", center, radiusMm: radius * this.unit, weight, nodeId: this.owner, ...rest });
  }

  dot(center: Vec2, radius: number): void {
    this.circle(center, radius, { fill: "black", weight: "thin" });
  }

  /** A closed shape round `at`, in symbol units. */
  shape(at: Vec2, points: Points, look: Look = {}): void {
    this.polyline(points.map(([x, y]) => ({ x: at.x + x * this.unit, y: at.y + y * this.unit })), { closed: true, fill: "mask", ...look });
  }

  arrow(at: Vec2, direction: Direction): void {
    const [c, s] = HEADING[direction];
    this.shape(at, ([[-5, 4], [5, 0], [-5, -4]] as const).map(([x, y]) => [x * c - y * s, x * s + y * c] as const), { fill: "black", weight: "thin" });
  }

  /** One row of lettering, `size` tall in symbol units; `at` is where its baseline starts, centres or ends. */
  text(at: Vec2, text: string, size: number, align: Align = "start", look: { readonly bold?: boolean; readonly mask?: boolean } = {}): void {
    if (text === "") return;
    const height = size * this.unit;
    const bold = look.bold ?? false;
    const wide = textWidth(bold ? "bold" : "regular", text, emForCapHeight(height));
    // A little room beside the words, so the text box never wraps them.
    const box = wide * 1.04 + 1;
    const left = align === "middle" ? box / 2 : align === "end" ? wide : 0;
    this.over.push({ shape: "text", textSizeMm: height, at: { x: at.x - left, y: at.y + height * 1.417 }, widthMm: box, lines: [{ text, bold }], nodeId: this.owner, align: align === "middle" ? "center" : "left", ...(look.mask ? { mask: true } : {}) });
  }
}
