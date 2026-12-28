// SPDX-License-Identifier: Apache-2.0

/** Cells of a CSV text, quotes and doubled quotes as RFC 4180 has them; or the row an open quote starts on. */
export function csvCells(text: string): string[][] | number {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  let from = 1;
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const endCell = () => { rows[rows.length - 1]?.push(cell); cell = ""; };
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src.charAt(i + 1) === '"') { cell += ch; i++; } else quoted = false;
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ""; from = rows.length; } else if (ch === ",") endCell();
    else if (ch === "\n") { endCell(); rows.push([]); } else cell += ch;
  }
  if (quoted) return from;
  if (cell || rows[rows.length - 1]?.length) endCell(); else rows.pop();
  return rows;
}
