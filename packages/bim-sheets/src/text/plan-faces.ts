import fontkit from "@pdf-lib/fontkit";
import type { PDFDocument, PDFFont } from "pdf-lib";
import { NOTE_FONT_CODEPOINTS, NOTE_FONT_FACES, sheetTextFamily, type NoteFace, type SheetScene } from "@permitzip/bim-kernel";
import { pdfSubsetTag } from "../pdf-primitives";
import { loadVerifiedFace, type NoteFontSource } from "./fonts";

export interface PlanFace {
  readonly font: PDFFont;
  readonly capHeight: number;
}

/**
 * The note face for plan text (room names, tags, marks) with a Latin
 * Extended-A letter the standard faces can't print, such as "ř", "ł" and "ő".
 * Undefined without such a letter, for a serif or fixed-width family, and when
 * a character is missing from the note faces too: that text keeps the standard
 * face and its stand-ins. A symbol alone ("≤", "Δ", "Ω") keeps them as well,
 * so a sheet with no such letters prints the same bytes.
 */
export function planFaces(doc: PDFDocument, standard: PDFFont, noteFonts: NoteFontSource | null, primitives: SheetScene["primitives"]) {
  const noteCodepoints = new Set<number>(NOTE_FONT_CODEPOINTS);
  const winAnsiSet = new Set<number>(standard.getCharacterSet());
  const faces = new Map<NoteFace, PlanFace>();
  const sheetCharacters = () => [...new Set(primitives.flatMap((p) => (p.kind === "text" ? [...p.text] : [])))].sort().join("");
  return async (text: string, fontFamily?: string, bold?: boolean, italic?: boolean): Promise<PlanFace | undefined> => {
    if (!noteFonts) return undefined;
    if (sheetTextFamily(fontFamily, "fallback") !== "sans") return undefined;
    const cps = [...text].map((c) => c.codePointAt(0) ?? 0);
    if (!cps.some((c) => c >= 0x100 && c <= 0x17f && !winAnsiSet.has(c)) || !cps.every((c) => noteCodepoints.has(c))) return undefined;
    const key: NoteFace = bold ? (italic ? "boldItalic" : "bold") : italic ? "italic" : "regular";
    let have = faces.get(key);
    if (!have) {
      doc.registerFontkit(fontkit);
      const bytes = await loadVerifiedFace(noteFonts, key);
      const font = await doc.embedFont(bytes, { subset: true, customName: `${pdfSubsetTag(`${key}\0${sheetCharacters()}`)}+MutinyBIMText-${key}`, features: { liga: false, clig: false, dlig: false, calt: false, rlig: false, kern: false } });
      have = { font, capHeight: NOTE_FONT_FACES[key].capHeight / NOTE_FONT_FACES[key].unitsPerEm };
      faces.set(key, have);
    }
    return have;
  };
}
