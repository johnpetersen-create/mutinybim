// SPDX-License-Identifier: Apache-2.0
import { reviewedLayout, disciplineBriefMarkdown, prepareDisciplineBrief, projectIntakeBoard } from "@permitzip/bim-kernel";

export const projectIntake = {
  reviewedLayout,
  projectIntakeBoard,
  portableDisciplineBrief(input: unknown) {
    const brief = prepareDisciplineBrief(input);
    return { brief, markdown: disciplineBriefMarkdown(brief) };
  },
};
