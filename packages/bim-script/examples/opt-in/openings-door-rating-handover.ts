import { defineScript } from "@permitzip/bim-script";

// Read the selected doors on the Openings add-on's synthetic Showcase.
// The reviewer supplies the method; the model only supplies the annotation.
export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "element_type", "part_type"] },
  parameters: {},
  run(ctx) {
    ctx.report("Door rating handover", ctx.read("openings.door_rating_handover", {
      doors: [
        { elementId: "op-door-2", readBy: "visual" },
        { elementId: "op-door-3", readBy: "held" },
      ],
    }));
  },
});
