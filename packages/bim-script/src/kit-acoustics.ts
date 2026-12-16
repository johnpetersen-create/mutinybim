import { acousticPanel, TREATMENT_SCHEDULE, treatmentTakeoff, type AcousticPanelSpec } from "@permitzip/bim-pack-architecture";
import type { ScriptContext } from "./context";
import { onWorking } from "./working";

export type { AcousticPanelSpec, AcousticReport } from "@permitzip/bim-pack-architecture";

export const acoustics = {
  panel(spec: AcousticPanelSpec) {
    return acousticPanel(spec);
  },
  schedule(ctx: ScriptContext, id: string, name = TREATMENT_SCHEDULE.name): string {
    ctx.edit({ type: "create_view", viewId: id, name, viewType: "schedule",
      props: { discipline: "architecture", scheduleV2: { ...TREATMENT_SCHEDULE, name } } });
    return id;
  },
  takeoff(ctx: ScriptContext, ids: readonly string[]) {
    return onWorking(ctx, "acoustics.takeoff", (model) => treatmentTakeoff(model.elements, ids));
  },
};
