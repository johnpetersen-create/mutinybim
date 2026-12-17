/** Keep every lookup key. Spend the remaining space on whole titles in catalog
 * order. Full titles and source stay available through search and example lookup. */
export function withExampleTitles<T extends { examples: string[] }>(index: T, titles: readonly string[], limit = 7000): T {
  let space = limit - 1 - JSON.stringify(index).length;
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
