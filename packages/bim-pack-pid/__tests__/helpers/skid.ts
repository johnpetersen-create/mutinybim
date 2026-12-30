/** The made-up pump skid of the Showcase, on a level of its own, built through real commands. */
import { asElementId, commandSchema, DEFAULT_SETTINGS, evaluateDiagram, executeCommand, withUpgradePolicy, type DiagramEvaluation, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { PID_PACK, PID_SHOWCASE, pidShowcaseCommands } from "../../src";

export const SET = PackSet.create([PID_PACK]);

export function run(model: ModelState, ...commands: readonly unknown[]): ModelState {
  return withPackSet(SET, () =>
    withUpgradePolicy(() => true, () =>
      commands.reduce<ModelState>((m, raw) => {
        const result = executeCommand(m, commandSchema.parse(raw));
        if (!result.ok) throw new Error(result.error.message);
        return { ...result.model, revision: (m.revision + 1) as Revision };
      }, model)));
}

export function skid(): ModelState {
  const empty: ModelState = { modelId: "pid-skid", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, ...pidShowcaseCommands("L1"));
}

export function drawn(model: ModelState): DiagramEvaluation {
  const view = model.elements[asElementId(PID_SHOWCASE.viewId)];
  const diagram = view?.kind === "view" ? withPackSet(SET, () => evaluateDiagram(model.elements, view, "imperial")) : null;
  if (!diagram) throw new Error("the example P&ID didn't draw");
  return diagram;
}

/** Every piece of lettering on the diagram. */
export const lettering = (model: ModelState): string[] =>
  drawn(model).items.flatMap((item) => ("note" in item && item.note ? item.note.paragraphs.map((p) => p.runs.map((r) => r.text).join("")) : []));

export const device = (mark: string) => asElementId(`pid-ex-${mark.toLowerCase()}`);
