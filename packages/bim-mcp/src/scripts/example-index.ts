export const REFERENCE_INDEX_LIMIT = 7000;

/** Keep every lookup key. Spend the remaining space on whole titles in catalog
 * order. Full titles and source stay available through search and example lookup. */
export function withExampleTitles<T extends { examples: string[] }>(
  index: T, titles: readonly string[], limit = REFERENCE_INDEX_LIMIT,
  compactHints?: (index: T) => T,
): T {
  let space = limit - 1 - JSON.stringify(index).length;
  // A growing catalog can fill the response before a single title is added.
  // Only then use shorter instructions, and remeasure the whole JSON payload.
  if (space < 0 && compactHints) {
    index = compactHints(index);
    space = limit - 1 - JSON.stringify(index).length;
  }
  const examples = index.examples.map((name, i) => {
    const title = titles[i];
    if (!title || name.replaceAll("-", " ").toLowerCase() === title.toLowerCase()) return name;
    // Count escaped quotes, newlines and backslashes as sent over MCP.
    const extra = JSON.stringify(title).length; // two JSON quotes replaced by ": "
    if (extra > space) return name;
    space -= extra;
    return `${name}: ${title}`;
  });
  return { ...index, examples };
}

/** The tasks map holds topic lookup strings. A value may be the recipe's name
 * or its exact task alias. Looking up either returns the canonical name and
 * complete recipe. Prefer redundant phrases first, then other multi-word
 * topics. Use single words only after exhausting those options. Never
 * replace a title unless the topic resolver confirms it reads the same recipe. */
export function compactTaskHints<T extends { tasks: Record<string, string> }>(
  index: T, resolvesTo: (task: string) => string | undefined, limit = REFERENCE_INDEX_LIMIT,
  mode: "redundant" | "all" = "all",
): T {
  let needed = JSON.stringify(index).length - limit + 1;
  if (needed <= 0) return index;
  const tasks = { ...index.tasks };
  const hints = Object.entries(tasks).flatMap(([task, name]) => {
    const saving = JSON.stringify(name).length - JSON.stringify(task).length;
    const words = task.toLowerCase().split(/\s+/);
    if (saving <= 0) return [];
    // A task can repeat the words of its title in a different order.
    // Consume each occurrence only once. The resolver below still has
    // to confirm the whole alias selects this exact recipe.
    const remaining = name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
    const repeated = words.every((word) => {
      const at = remaining.indexOf(word);
      if (at < 0) return false;
      remaining.splice(at, 1);
      return true;
    });
    const priority = words.length < 2 ? 2 : repeated ? 0 : 1;
    if (mode === "redundant" && priority !== 0) return [];
    return [{ task, name, saving, priority }];
  }).sort((a, b) => a.priority - b.priority || b.saving - a.saving);
  for (const { task, name, saving } of hints) {
    if (needed <= 0) break;
    if (resolvesTo(task) !== name) continue;
    tasks[task] = task;
    needed -= saving;
  }
  return { ...index, tasks };
}

/** Spend remaining space on whole
 * namespace hints. Always retain each namespace and every top-level lookup. */
export function compactNamespaceHints<T extends { kit: string[] }>(
  index: T, keys: readonly string[], limit = REFERENCE_INDEX_LIMIT,
): T {
  if (JSON.stringify(index).length < limit) return index;
  const kit = index.kit.map((line, i) => keys[i] || line);
  let space = limit - 1 - JSON.stringify({ ...index, kit }).length;
  for (const [i, line] of index.kit.entries()) {
    const extra = JSON.stringify(line).length - JSON.stringify(kit[i]).length;
    if (extra > space) continue;
    kit[i] = line;
    space -= extra;
  }
  return { ...index, kit };
}

type RecipeTopics = readonly { readonly name: string; readonly task: string; readonly topics: readonly string[] }[];

/** A task key can already say everything in its value. Use an authored
 * topic for the lookup in that case, then as a last resort for distinct
 * names. Never infer a topic by truncating text: tags can collide with
 * other recipes, commands or functions. */
function compactRecipeTopics<T extends { tasks: Record<string, string> }>(
  index: T, recipes: RecipeTopics, resolvesTo: (topic: string) => string | undefined, limit: number, keepDistinct: boolean,
): T {
  let needed = JSON.stringify(index).length - limit + 1;
  if (needed <= 0 || !recipes.length) return index;
  const tasks = { ...index.tasks };
  // Like the task index, take the last recipe for each shared task.
  const byTask = new Map(recipes.map((recipe) => [recipe.task, recipe]));
  const hints = Object.entries(tasks).flatMap(([task, current]) => {
    const recipe = byTask.get(task);
    if (!recipe) return [];
    const repeated = current.toLowerCase() === task.toLowerCase();
    const size = JSON.stringify(current).length;
    return recipe.topics.flatMap((topic) => {
      // Before dropping an entire namespace hint, keep both cues by using a
      // shorter authored topic that adds information beyond the task key.
      const cue = topic.toLowerCase();
      const inTitle = current.toLowerCase().includes(cue);
      // A short, plain-language synonym can distinguish tasks too.
      // Reserve opaque abbreviations and secondary phrases for last resort.
      const word = /^\p{Ll}+$/u.test(topic);
      if (keepDistinct && !repeated && (task.toLowerCase().includes(cue) || (!inTitle && !word))) return [];
      const saving = size - JSON.stringify(topic).length;
      // Prefer an exact title fragment. A distinct authored synonym is
      // still useful before losing a namespace count and its example.
      const priority = repeated ? 0 : inTitle ? 1 : 2;
      return saving > 0 ? [{ task, current, topic, saving, priority, name: recipe.name }] : [];
    });
  }).sort((a, b) => a.priority - b.priority || b.saving - a.saving);
  for (const { task, current, topic, saving, name } of hints) {
    if (needed <= 0) break;
    if (tasks[task] !== current || resolvesTo(topic) !== name) continue;
    tasks[task] = topic;
    needed -= saving;
  }
  return { ...index, tasks };
}

/** Repeated words are cheap to omit. Preserve distinct recipe cues
 * ahead of namespace examples, which are available by namespace lookup.
 * Use other verified aliases only if the short namespace list still overflows. */
export function compactReferenceHints<T extends { kit: string[]; tasks: Record<string, string> }>(
  index: T, keys: readonly string[], resolvesTo: (task: string) => string | undefined, limit = REFERENCE_INDEX_LIMIT,
  recipes: RecipeTopics = [],
): T {
  const concise = compactRecipeTopics(compactTaskHints(index, resolvesTo, limit, "redundant"), recipes, resolvesTo, limit, true);
  const short = compactNamespaceHints(concise, keys, limit);
  return compactRecipeTopics(compactTaskHints(short, resolvesTo, limit), recipes, resolvesTo, limit, false);
}

/** The last rung: every hint is already short and the example names alone
 * still overflow. List whole names in catalog order while they fit and count
 * the rest. Any name, listed or not, reads with {example}, and an unknown name
 * answers with every name, so no example drops out of reach. */
export function compactExampleNames<T extends { examples: string[] }>(index: T, limit = REFERENCE_INDEX_LIMIT): T {
  if (JSON.stringify(index).length < limit) return index;
  const count = index.examples.length;
  if (!count) return index;
  const notice = (n: number) => `${n} more; {example:"<name>"} reads any, and an unknown name lists all`;
  // Measure the empty array once. Each name adds its escaped JSON and a
  // separator, while the count in the notice may lose a digit (10 to 9).
  let size = JSON.stringify({ ...index, examples: [], examples_more: notice(count) }).length;
  let kept = 0;
  for (const name of index.examples) {
    const rest = count - kept;
    size += JSON.stringify(name).length + (kept ? 1 : 0) + String(rest - 1).length - String(rest).length;
    if (size >= limit) break;
    kept++;
  }
  return Object.fromEntries(Object.entries(index).flatMap(([key, value]) => key === "examples"
    ? [[key, index.examples.slice(0, kept)], ["examples_more", notice(count - kept)]]
    : [[key, value]])) as T;
}
