// SPDX-License-Identifier: Apache-2.0
/**
 * Turn what people called in a round of `find-the-mistakes` into questions.
 *
 * A round isn't saved, so give it the numbers that were called: each right
 * call read its number out. Every number that still has a finding behind it
 * becomes one question, pinned to the elements or the place, and shows with
 * the model's other questions. Running it again asks nothing twice, and names
 * the numbers that have been fixed since.
 *
 * Run it on a model that has the game: `called` "2, 5".
 */
import { defineScript, documents, games } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Asked a question for each finding people called in a round of Find the mistakes." },
  reads: { all: true },
  parameters: {
    game: { type: "text", label: "The game, by its view's name or id", maxLength: 200, default: "Find the mistakes" },
    called: { type: "text", label: "Numbers that were called, such as 2, 5 (none: every find)", maxLength: 200, default: "" },
    askOf: { type: "text", label: "Who should answer", maxLength: 60, default: "Design team" },
  },
  run(ctx, values) {
    const called = new Set(values.called.split(/[\s,]+/).filter(Boolean).map(Number));
    const isGame = games.list(ctx).some((g) => g.name === values.game || g.id === values.game);
    if (!isGame) {
      ctx.report("No game", `Nothing here is called "${values.game}". Run find-the-mistakes first.`);
      ctx.label("No game to read");
      return;
    }
    const finds = games.finds(ctx, values.game);
    const wanted = called.size > 0 ? finds.filter((f) => called.has(f.number)) : finds;
    const unknown = [...called].filter((n) => !finds.some((f) => f.number === n));
    const asked: number[] = [], before: number[] = [], fixed: number[] = [];
    for (const { number, key, stand, wrong, says, elementIds } of wanted) {
      const id = `found-${key}`;
      if (ctx.model.find(id)) before.push(number);
      else if (!wrong) fixed.push(number);
      else {
        const at = ctx.model.find(stand);
        documents.addQuestion(ctx, {
          id, askOf: values.askOf, text: `${says} Found on a walk (number ${number}). How should it be put right?`,
          ...(elementIds.length > 0 ? { elementIds } : at?.kind === "part" ? { point: { levelId: at.levelId, position: at.position } } : {}),
        });
        asked.push(number);
      }
    }
    ctx.report("Asked", asked);
    ctx.report("Asked before", before);
    ctx.report("Fixed since", fixed);
    ctx.report("Not a find", unknown);
    ctx.label(asked.length > 0 ? `Asked ${asked.length} question${asked.length === 1 ? "" : "s"} from the walk` : "Nothing new to ask");
  },
});
