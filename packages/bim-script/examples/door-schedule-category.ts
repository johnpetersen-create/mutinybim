// SPDX-License-Identifier: Apache-2.0
// A door is a class, not one of the legacy schedule categories.
import { defineScript, documents, type ScheduleSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "element_type"] },
  parameters: { try_unsupported_category: { type: "boolean", label: "Try the unsupported door category", default: false } },
  run(ctx, input) {
    const selection = { id: "demo-door-class-schedule", name: "Door class exercise", columns: ["mark", "fire_rating"] };
    if (input.try_unsupported_category) {
      documents.schedule(ctx, { ...selection, category: "door" } as unknown as ScheduleSpec);
      return;
    }
    documents.schedule(ctx, { ...selection, classes: ["arch.door"] });
    ctx.note({ publicNote: "Demonstrate the door schedule class and native fire-rating column." });
    ctx.label("Create a door class schedule");
  },
});
