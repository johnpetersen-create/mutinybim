/** A paper as a CAD page setup names it: the name `DWG To PDF.pc3` gives it, its size as the plotter holds it, and whether the plot turns a quarter turn onto it. */
export interface CadPaper {
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly turned: boolean;
}

/** `[family, size, short side, long side, upright only]`, each to the plotter's edge. A few sizes come only upright, so a landscape sheet turns onto them. */
type PaperRow = readonly [family: "ARCH" | "ANSI" | "ISO", size: string, short: number, long: number, uprightOnly?: true];

const PAPERS: readonly PaperRow[] = [
  ["ARCH", "A", 9, 12],
  ["ARCH", "B", 12, 18],
  ["ARCH", "C", 18, 24],
  ["ARCH", "D", 24, 36],
  ["ARCH", "E1", 30, 42, true],
  ["ARCH", "E", 36, 48, true],
  ["ANSI", "A", 8.5, 11],
  ["ANSI", "B", 11, 17],
  ["ANSI", "C", 17, 22],
  ["ANSI", "D", 22, 34],
  ["ANSI", "E", 34, 44, true],
  ["ANSI", "F", 28, 40, true],
  ["ISO", "A5", 148, 210],
  ["ISO", "A4", 210, 297],
  ["ISO", "A3", 297, 420],
  ["ISO", "A2", 420, 594],
  ["ISO", "A1", 594, 841],
  ["ISO", "A0", 841, 1189, true],
];

const INCH_MM = 25.4;
/** A paper matches a named size this close, mm. */
const MATCH_MM = 0.5;

/** The plotter's paper for a sheet, or null for a size it doesn't have. */
export function cadPaper(sheet: { readonly x: number; readonly y: number }): CadPaper | null {
  const landscape = sheet.x > sheet.y;
  for (const [family, size, short, long, uprightOnly] of PAPERS) {
    const mm = family === "ISO" ? 1 : INCH_MM;
    if (Math.abs(Math.min(sheet.x, sheet.y) - short * mm) > MATCH_MM || Math.abs(Math.max(sheet.x, sheet.y) - long * mm) > MATCH_MM) continue;
    const turned = landscape && uprightOnly === true;
    const [width, height] = landscape && !turned ? [long, short] : [short, long];
    return {
      name: `${family}_full_bleed_${size}_(${width.toFixed(2)}_x_${height.toFixed(2)}_${family === "ISO" ? "MM" : "Inches"})`,
      widthMm: width * mm,
      heightMm: height * mm,
      turned,
    };
  }
  return null;
}
