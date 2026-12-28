// SPDX-License-Identifier: Apache-2.0
import { disciplineLabel, disciplinesInUse, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";

export const FOCUSED_LAYOUT_SHEET = "sheet-g946-focused";

/** G-946 records the state at seeding. Unlike this paper snapshot, the editor follows later edits. */
export function showcaseFocusedLayout(model: ModelState): Command[] {
  const rows = withModelStatePacks(model, () => {
    const read = disciplinesInUse(model.elements);
    const classes = read.disciplines.map(d => ({ label: disciplineLabel(d.discipline), count: d.elements }));
    return [...classes, { label: "Unclassified", count: read.unclassified.elements }];
  });
  const sheetId = FOCUSED_LAYOUT_SHEET;
  const items: Command[] = [
    { type: "create_sheet", sheetId, number: "G-946", name: "FOCUSED LAYOUT", discipline: "general", group: "General", sortOrder: 946, titleBlock: "ansi_b_mutinybim" },
  ];
  function note(id: string, x: number, y: number, width: number, text: string, textSize = 2.8, bold = false) {
    items.push({ type: "create_text_note", itemId: "g946-" + id, ownerId: sheetId, at: { x, y }, width, textSize, paragraphs: [{ runs: [{ text, bold }] }] });
  }
  note("heading", 20, 20, 315, "Which tools stay on the ribbon?", 5, true);
  note("legend", 20, 35, 315, "Focused keeps a trade tab visible when at least one element belongs to its discipline.");
  note("graph", 20, 56, 170, "ELEMENTS BY DISCIPLINE", 3.3, true);
  note("basis", 20, 66, 170, "Showcase snapshot before this sheet was added.");
  const largest = rows.reduce((n, row) => Math.max(n, row.count), 1);
  const step = Math.min(14, 137 / rows.length);
  rows.forEach(({ label, count }, i) => {
    const y = 82 + step * i;
    note("label-" + i, 20, y, 48, label);
    note("count-" + i, 161, y, 28, String(count), 2.8, true);
    if (!count) return;
    const end = 72 + 82 * count / largest;
    items.push({
      type: "add_drawing_item", itemId: "g946-bar-" + i, ownerId: sheetId, shape: "region",
      points: [{ x: 72, y }, { x: end, y }, { x: end, y: y + 4 }, { x: 72, y: y + 4 }],
      fill: { pattern: "solid", grey: 0.25, tone: "ink" }, lineStyle: { weight: "thin" },
    });
  });
  note("try", 202, 56, 130, "TRY IT IN THE EDITOR", 3.3, true);
  note("switch", 202, 73, 130, "1   Choose Appearance > Layout > Focused.", 3.2, true);
  note("keep", 202, 87, 130, "Model, Annotate, Modify, Views and Sheets stay visible. The editor checks the classes used in the model as you work.");
  note("find", 202, 117, 130, "2   Open More tabs and choose Manage.", 3.2, true);
  note("reveal", 202, 131, 130, "It stays on the ribbon for this visit. Press / to search even the tools on hidden tabs.");
  note("return", 202, 161, 130, "3   Choose Full to see every tab.", 3.2, true);
  note("unchanged", 202, 175, 130, "The layout changes only your workspace. Your model and the drawings stay the same.");
  note("dark", 202, 198, 130, "4   Try Dark in the web app.", 3.2, true);
  note("card-link", 202, 211, 130, "Choose Dark in the account menu, then open Settings. In the Your AI card, look for the underlined link “Connect it to your models”.");
  note("script", 20, 236, 315, "For current counts, run checks.disciplinesInUse(ctx) in BIMScript with full model access.");
  return items;
}
