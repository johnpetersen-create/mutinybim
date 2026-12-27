/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { executeCommand, withUpgradePolicy, type Command } from "@permitzip/bim-kernel";
import { KIT_ENTRIES } from "@permitzip/bim-script";
import { starterModel } from "../src/cli";
import { runScriptThroughCoreTools } from "../src/examples";

test.each(["markups.sheetsWithMarkups", "markups.renderAllMarkedSheets"])(
  "%s example finds an existing open comment without changing the sheet",
  async (name) => {
    const source = KIT_ENTRIES.find(entry => entry.name === name)?.example;
    if (!source) throw new Error(`Missing example for ${name}`);
    let model = starterModel("sheet-review");
    function add(command: Command) {
      const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    }
    add({ type: "create_sheet", sheetId: "lighting", number: "E-204", name: "Lighting" });
    add({
      type: "add_sheet_markup", sheetId: "lighting", itemId: "pin",
      points: [{ x: 120, y: 100 }, { x: 124, y: 104 }],
      markup: { tool: "marker", markupKind: "comment", status: "open", note: "Check fixture spacing." },
    });

    const run = await runScriptThroughCoreTools(model, source, {
      repoRoot: resolve(__dirname, "../../.."), apply: false, acceptReports: true,
    });
    expect(run.preview).toMatchObject({
      status: "reported", nothing_changed: true,
      report: [{ value: [{ number: "E-204", openCount: 1, markupIds: ["pin"] }] }],
    });
    expect(run.preview).not.toHaveProperty("apply_with");
    if (name === "markups.renderAllMarkedSheets") {
      expect(run.preview?.rendered_images).toMatchObject([{ target_id: "lighting" }, { target_id: "lighting" }]);
    }
    expect(run.model).toEqual(model);
  },
  60_000,
);
