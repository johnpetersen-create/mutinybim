/** @jest-environment node */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyPicture, transform } from "../../docs-site/assemble";

const pages = new Map([["docs/guide/editor-tour.md", "guide/editor-tour.md"], ["docs/SCRIPTING.md", "SCRIPTING.md"]]);

function onSite(markdown: string) {
  const images = new Set<string>();
  return { text: transform(markdown, "docs/guide/editor-tour.md", pages, images), images: [...images] };
}

describe("pictures on the docs site", () => {
  it("shows a Markdown picture from the site, and still links other files to GitHub", () => {
    expect(onSite("![The [new] plan](images/plan.png) [script](../SCRIPTING.md#run) [code](../../packages/a.ts)")).toEqual({
      text: "![The [new] plan](../docs/guide/images/plan.png) [script](../SCRIPTING.md#run) [code](https://github.com/permitzip/mutinybim/blob/main/packages/a.ts)",
      images: ["docs/guide/images/plan.png"],
    });
    expect(onSite("![The `door` tool](images/plan.png?raw=true)")).toEqual({ text: "![The `door` tool](../docs/guide/images/plan.png)", images: ["docs/guide/images/plan.png"] });
  });

  it("shows GitHub's HTML pictures, with the dark one for the dark theme", () => {
    expect(onSite(`<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/dark.png">
  <img alt="A door" src="images/light.png" width="440">
</picture>`)).toEqual({
      text: "![A door](../docs/guide/images/light.png){.light-only width=440}![A door](../docs/guide/images/dark.png){.dark-only width=440}",
      images: ["docs/guide/images/light.png", "docs/guide/images/dark.png"],
    });
    expect(onSite('<img alt="A door" src="images/light.png" width="720">').text).toBe("![A door](../docs/guide/images/light.png){width=720}");
    expect(onSite('<img alt="Choose File > Open" src=\'images/light.png\'>').text).toBe("![Choose File > Open](../docs/guide/images/light.png)");
  });

  it("keeps a link with braces in it whole, and leaves words in brackets alone", () => {
    expect(onSite("The rate [W](per hour), [guide](<../SCRIPTING.md>)").text).toBe("The rate [W](per hour), [guide](<../SCRIPTING.md>)");
    expect(onSite("[code](../../packages/{a}/b.ts)").text).toBe("[code](https://github.com/permitzip/mutinybim/blob/main/packages/&#123;a&#125;/b.ts)");
  });

  it("leaves code as written", () => {
    const code = "`Fan Rate [W](TimeStep)`\n```html\n<img src=\"a.png\">\n```\n~~~md\n![A](a.png)\n~~~\n````md\n```\n![A](a.png)\n```\n````\n``[a](b.md) ` ``\n- ```ts\n  const fence = \"```\", link = \"[a](b.md)\";\n  ```";
    expect(onSite(code)).toEqual({ text: code, images: [] });
  });
});

describe("copying pictures into the site", () => {
  const page = "docs/guide/editor-tour.md";
  let root: string;
  let content: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "site-pictures-"));
    content = join(root, "content");
    mkdirSync(content);
    mkdirSync(join(root, "docs/images"), { recursive: true });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("copies the local picture at its repository path, leaving external images alone", () => {
    const { images } = onSite("![Plan](../images/My%20plan.png?raw=true) ![Other](https://example.org/other.png)");
    expect(images).toEqual(["docs/images/My plan.png"]);
    writeFileSync(join(root, "docs/images/My plan.png"), "plan");
    for (const image of images) copyPicture(page, image, root, content);
    expect(readFileSync(join(content, "docs/images/My plan.png"), "utf8")).toBe("plan");
  });

  it("names the page and missing picture even if the site already has a file at that path", () => {
    mkdirSync(join(content, "docs/images"), { recursive: true });
    writeFileSync(join(content, "docs/images/gone.png"), "wrong");
    expect(() => copyPicture(page, "docs/images/gone.png", root, content)).toThrow("docs/guide/editor-tour.md: missing picture docs/images/gone.png");
  });

  it("refuses paths outside the repository, non-images and directories", () => {
    writeFileSync(join(root, "notes.txt"), "notes");
    mkdirSync(join(root, "docs/images/folder.png"));
    for (const image of ["../plan.png", "docs/../notes.txt", "notes.txt", "docs/images/folder.png", "/plan.png", "..\\plan.png"]) {
      expect(() => copyPicture(page, image, root, content)).toThrow(page);
    }
    expect(existsSync(join(content, "notes.txt"))).toBe(false);
  });

  it("does not follow a linked picture directory", () => {
    writeFileSync(join(root, "docs/images/plan.png"), "plan");
    symlinkSync(join(root, "docs/images"), join(root, "alias"), "junction");
    expect(() => copyPicture(page, "alias/plan.png", root, content)).toThrow(page);
    expect(existsSync(join(content, "alias"))).toBe(false);
  });
});
