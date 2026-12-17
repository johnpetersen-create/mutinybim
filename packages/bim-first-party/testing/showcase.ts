import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import type { ModelState } from "@permitzip/bim-kernel";

/** Construct the full campus once per suite, after add-ons are installed.
 * Replay a saved copy so every host has independent records, revisions,
 * approvals and private notes. No mesh, connector or route is omitted. */
export function withShowcaseFixture(): (modelId?: string) => ModelState {
  let saved: string;
  beforeAll(() => { saved = JSON.stringify(createShowcaseDemoModel()); });
  return (modelId = "showcase-demo") => {
    const model: ModelState = JSON.parse(saved);
    return { ...model, modelId };
  };
}
