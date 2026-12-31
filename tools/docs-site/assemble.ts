/**
 * Gathers the docs site's pages into tools/docs-site/content/ (git-ignored):
 * the repository's hand-written docs, the reference generated fresh from the
 * code (tools/docs), llms.txt, llms-full.txt and the kit's declarations, and
 * a theme stylesheet made from the bim-ui theme. Run from the repository root
 * (`npm run assemble` in this folder does).
 *
 * Links between gathered pages stay relative; a link to anything else in the
 * repository (a package, a source file) becomes a link to it on GitHub. The
 * pictures the pages show are copied too, each at its path in the repository.
 */
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { mutinyDarkTheme, mutinyDefaultTheme, themeToCssVars } from "@permitzip/bim-ui";
import { docFiles, publishedIndexPage, REFERENCE_DIR, REPO_ROOT, siteOnlyFiles } from "../docs/generate";

const SITE = join(REPO_ROOT, "tools/docs-site");
const CONTENT = join(SITE, "content");
const REPO_URL = process.env.MUTINYBIM_DOCS_REPO_URL ?? "https://github.com/permitzip/mutinybim";
const BRANCH = process.env.MUTINYBIM_DOCS_BRANCH ?? "main";

/**
 * Root files the site carries, and where. Everything under docs/ keeps its path with docs/ dropped,
 * so docs/README.md is the home page. The root README is laid out in HTML for GitHub, which the site
 * shows as text, so links to it go to GitHub.
 */
const ROOT_PAGES: Readonly<Record<string, string>> = {
  "ROADMAP.md": "project/roadmap.md",
  "CONTRIBUTING.md": "project/contributing.md",
  "AGENTS.md": "project/agents.md",
  "GOVERNANCE.md": "project/governance.md",
  "SECURITY.md": "project/security.md",
};

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    const entry = lstatSync(full);
    return entry.isDirectory() ? walk(full) : entry.isFile() ? [full] : [];
  });
}

/** Repository path → site path, for every page the site carries. */
function sitePaths(generated: ReadonlyMap<string, string>): Map<string, string> {
  const map = new Map<string, string>(Object.entries(ROOT_PAGES));
  const handWritten = walk(join(REPO_ROOT, "docs")).map((f) => relative(REPO_ROOT, f).split("\\").join("/"));
  for (const path of [...handWritten, ...generated.keys()]) {
    // A folder's README.md is its index page (/guide/ serves guide/index.md).
    if (path.startsWith("docs/") && path.endsWith(".md")) map.set(path, path.slice("docs/".length).replace(/(^|\/)README\.md$/, "$1index.md"));
  }
  return map;
}

/** An HTML picture. A > inside a quoted description doesn't end it. */
const IMG = /<img\s(?:"[^"]*"|'[^']*'|[^"'>])*>/;

/** GitHub's HTML pictures as Markdown, because the site turns raw HTML off. The dark one follows the site's own switch (custom.css). */
function htmlPictures(text: string): string {
  const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}=(["'])(.*?)\\1`, "s"))?.[2] ?? "";
  const image = (img: string, src: string, only?: "light" | "dark") => {
    const width = attr(img, "width");
    const marks = [only && `.${only}-only`, width && `width=${width}`].filter(Boolean).join(" ");
    return `![${attr(img, "alt").replace(/[[\]]/g, "\\$&")}](${src})${marks && `{${marks}}`}`;
  };
  return text
    .replace(/<picture>[\s\S]*?<\/picture>/g, (block) => {
      const img = block.match(IMG)?.[0];
      const dark = block.match(/<source\s[^>]*prefers-color-scheme: dark[^>]*>/)?.[0];
      return img && dark ? image(img, attr(img, "src"), "light") + image(img, attr(dark, "srcset"), "dark") : (img ?? block);
    })
    .replace(new RegExp(IMG, "g"), (img) => image(img, attr(img, "src")));
}

/** One page's Markdown, made safe for VitePress (which renders Markdown as a Vue template) and with its links mapped. Adds the pictures it shows to `images`. */
export function transform(text: string, repoPath: string, pages: ReadonlyMap<string, string>, images: Set<string>): string {
  const here = pages.get(repoPath) ?? repoPath;
  const out = text
    .replace(/<!--[\s\S]*?-->\n?/g, "")
    // <details> is GitHub's fold; VitePress has its own container.
    .replace(/<details><summary>(.*?)<\/summary>/g, "::: details $1")
    .replace(/<\/details>/g, ":::");
  const mapLinks = (prose: string) =>
    prose.replace(/(!\[(?:\\.|\[[^\]]*\]|[^[\]\\])*)?\]\((?!<)([^)\s]+)(?=\)|\s+["'])/g, (whole, image: string | undefined, target: string) => {
      if (/^(https?:|mailto:|#)/.test(target)) return whole;
      // Not the # of an escaped brace.
      const [path = "", anchor] = target.split(/(?<!&)#/);
      const repoTarget = posix.normalize(posix.join(posix.dirname(repoPath), path));
      if (image !== undefined) {
        const file = repoTarget.replace(/\?.*/, "");
        images.add(decodeURI(file));
        return `${image}](${posix.relative(posix.dirname(here), file)}`;
      }
      const mapped = pages.get(repoTarget);
      const hash = anchor ? `#${anchor}` : "";
      if (mapped) return `](${posix.relative(posix.dirname(here), mapped) || posix.basename(mapped)}${hash}`;
      const kind = existsSync(join(REPO_ROOT, repoTarget)) && statSync(join(REPO_ROOT, repoTarget)).isDirectory() ? "tree" : "blob";
      return `](${REPO_URL}/${kind}/${BRANCH}/${repoTarget}${hash}`;
    });
  // Vue would read {{ }} as an expression, and markdown-it-attrs a trailing { } as attributes. Only a picture's own are meant.
  return outsideCode(out, (prose) => mapLinks(htmlPictures(prose.replace(/\{/g, "&#123;").replace(/\}/g, "&#125;"))));
}

/** A fence, from its own line to a line of at least as many marks, or code in a line. */
const CODE = /^[ \t>*+\-\d.]*(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?\n)?[ \t>]*\1[`~]*[ \t]*$|(?<!`)(`+)(?!`)[^\n]*?(?<!`)\2(?!`)/gm;

/** Change the text outside fenced and inline code, which is shown as written. A picture's description can hold code, so the text stays in one piece. */
function outsideCode(text: string, change: (prose: string) => string): string {
  const code: string[] = [];
  const prose = text.replace(CODE, (part) => `\uE000${code.push(part) - 1}\uE000`);
  return change(prose).replace(/\uE000(\d+)\uE000/g, (_, i) => code[Number(i)] ?? "");
}

function firstHeading(text: string, fallback: string): string {
  return text.match(/^#\s+(.+)$/m)?.[1]?.replace(/`/g, "").trim() ?? fallback;
}

/** The sidebar: guide, reference, then the project docs, each in a stable order. */
function sidebar(pages: ReadonlyMap<string, string>, titles: ReadonlyMap<string, string>): unknown {
  const link = (sitePath: string) => `/${sitePath.replace(/(^|\/)(README|index)\.md$/, "$1").replace(/\.md$/, "")}`;
  const items = (filter: (p: string) => boolean, order?: readonly string[]) =>
    [...pages.values()]
      .filter(filter)
      .sort((a, b) => {
        const ia = order?.indexOf(a) ?? -1;
        const ib = order?.indexOf(b) ?? -1;
        if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        return a.localeCompare(b);
      })
      .map((p) => ({ text: titles.get(p) ?? p, link: link(p) }));
  return [
    { text: "Guide", items: items((p) => p.startsWith("guide/"), ["guide/index.md", "guide/getting-started.md", "guide/editor-tour.md", "guide/connect-claude.md"]) },
    { text: "Building on MutinyBIM", items: items((p) => !p.includes("/") && p !== "index.md", ["ARCHITECTURE.md", "SCRIPTING.md", "CONNECT-AN-AGENT.md", "ADD-ON-CONTRACT.md", "YOUR-FIRST-ADD-ON.md"]) },
    { text: "Reference", items: items((p) => p.startsWith("reference/") && !p.startsWith("reference/script-kit/"), ["reference/index.md", "reference/examples.md", "reference/recipes.md"]) },
    { text: "Script kit", collapsed: false, items: items((p) => p.startsWith("reference/script-kit/"), ["reference/script-kit/ctx.md", "reference/script-kit/define-script.md", "reference/script-kit/units.md", "reference/script-kit/building.md", "reference/script-kit/routes.md", "reference/script-kit/equipment.md", "reference/script-kit/parts.md", "reference/script-kit/part-builder.md", "reference/script-kit/documents.md", "reference/script-kit/checks.md"]) },
    { text: "Project", collapsed: true, items: items((p) => p.startsWith("project/")) },
  ];
}

/** The bim-ui theme as VitePress's light and dark variables (VitePress marks dark with html.dark). */
function themeCss(): string {
  const block = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join("\n");
  return `/* Generated by tools/docs-site/assemble.ts from @permitzip/bim-ui's theme. */\n:root {\n${block(themeToCssVars(mutinyDefaultTheme))}\n}\nhtml.dark {\n${block(themeToCssVars(mutinyDarkTheme))}\n}\n`;
}

/** Copy a regular image from the repository, never a linked file or directory. */
export function copyPicture(page: string, image: string, root: string, content: string): void {
  const parts = image.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[:\\]/.test(part)) || !/\.(avif|gif|jpe?g|png|svg|webp)$/i.test(image)) {
    throw new Error(`${page}: expected a picture in the repository, got ${image}`);
  }
  let source = root;
  let destination = content;
  for (const part of parts.slice(0, -1)) {
    source = join(source, part);
    destination = join(destination, part);
    if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${page}: missing picture ${image}`);
    if (!existsSync(destination)) mkdirSync(destination);
    if (!lstatSync(destination).isDirectory()) throw new Error(`${page}: invalid picture destination for ${image}`);
  }
  const file = join(root, image);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`${page}: missing picture ${image}`);
  copyFileSync(file, join(content, image), constants.COPYFILE_EXCL);
}

async function main(): Promise<void> {
  const generated = await docFiles();
  const published = new Map(generated);
  published.set(`${REFERENCE_DIR}/README.md`, publishedIndexPage());
  const readRepoFile = (path: string) => generated.get(path) ?? readFileSync(join(REPO_ROOT, path), "utf8");
  const readSitePage = (path: string) => published.get(path) ?? readRepoFile(path);
  const pages = sitePaths(published);

  rmSync(CONTENT, { recursive: true, force: true });
  const titles = new Map<string, string>();
  const copied = new Set<string>();
  for (const [repoPath, sitePath] of pages) {
    const text = readSitePage(repoPath);
    titles.set(sitePath, firstHeading(text, sitePath));
    const full = join(CONTENT, sitePath);
    mkdirSync(dirname(full), { recursive: true });
    const images = new Set<string>();
    writeFileSync(full, transform(text, repoPath, pages, images));
    for (const image of images) {
      if (copied.has(image)) continue;
      copyPicture(repoPath, image, REPO_ROOT, CONTENT);
      copied.add(image);
    }
  }

  // Served as-is: the agent index, the full text, the kit's declarations, the brand marks.
  const pub = join(CONTENT, "public");
  mkdirSync(join(pub, "reference"), { recursive: true });
  writeFileSync(join(pub, "llms.txt"), readRepoFile("llms.txt"));
  for (const [path, text] of siteOnlyFiles(generated, readRepoFile)) {
    writeFileSync(join(pub, path.replace(/^docs\//, "")), text);
  }
  cpSync(join(REPO_ROOT, "packages/bim-ui/assets"), join(pub, "brand"), { recursive: true });

  writeFileSync(join(SITE, ".vitepress/sidebar.generated.json"), JSON.stringify(sidebar(pages, titles), null, 2));
  writeFileSync(join(SITE, ".vitepress/theme/mutiny.generated.css"), themeCss());
  process.stdout.write(`assembled ${pages.size} pages into tools/docs-site/content\n`);
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
