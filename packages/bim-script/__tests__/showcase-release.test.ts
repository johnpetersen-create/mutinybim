/** @jest-environment node */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import {
  branches, checkScriptOutput, defineScript, kitDeclarations, kitExample, parseScriptOutput, rendering,
  runScript, searchReference, showcaseRequestSchema, sliceModel, type ScriptContext, type ShowcaseRequest,
} from "../src/index";
import { typeCheck } from "./support/type-check";

const model = createDemoModel("release-demo");
const id = "40000000-1111-4000-8000-000000000001";
const link = "40000000-1111-4000-8000-000000000002";
const save = { action: "save", title: "Pavilion", requestId: id } as const;
const publish = { action: "publish", id, listed: false, portfolio: true, consent: true } as const;
const cover = { action: "cover", id, link: null, source: "render", file: "exterior", coverVersion: "original" } as const;
const upload = { ...cover, source: "upload", file: "40000000-1111-4000-8000-000000000003" } as const;
const withdraw = { action: "withdraw", id, link } as const;
const requests: ShowcaseRequest[] = [
  { action: "status" }, save, { ...save, description: "Guest walk", organization: link, slug: "sample", file: "plan" },
  cover, { ...cover, link, coverVersion: id, consent: true },
  upload, { ...upload, link, consent: true }, { ...upload, id: link, link, consent: true },
  { action: "cover", id, link: null, source: "auto", coverVersion: id },
  publish, { ...publish, listed: true, portfolio: false }, { ...publish, portfolio: false }, withdraw,
];

function run(run: (ctx: ScriptContext) => void, kind: "layout" | "route" | "part" = "layout") {
  return runScript(defineScript({ kind, parameters: {}, reads: {}, run }), {
    values: {}, scriptHash: "sha256:test", slice: sliceModel(model, {}, [], [], {}),
  });
}

it.each(requests)("keeps one $action request through the sandbox boundary without editing", async request => {
  const output = await run(ctx => rendering.showcaseRelease(ctx, request));
  expect(output).toMatchObject({ kind: "edits", steps: 0, batches: [], showcase: request });
  expect(parseScriptOutput(JSON.parse(JSON.stringify(output)))).toEqual(output);
  expect(checkScriptOutput(model, output)).toMatchObject({ kind: "edits", ok: true, steps: 0 });
  expect(await run(ctx => rendering(ctx).showcaseRelease(request))).toEqual(output);
});

it("requires explicit destinations, consent, identities and strict request fields", async () => {
  for (const request of [
    { ...publish, consent: false }, { ...publish, consent: undefined }, { ...publish, listed: undefined },
    { ...publish, portfolio: undefined }, { ...publish, id: "" }, { ...withdraw, link: "a different link" },
    { ...save, title: " " }, { ...save, organization: "a company name" }, { ...save, slug: "../foo" },
    { ...cover, file: " " }, { ...cover, file: undefined }, { ...cover, source: "auto" },
    { ...cover, link }, { ...cover, link, consent: false }, { ...cover, link: undefined },
    { ...cover, coverVersion: "current" }, { ...cover, coverVersion: undefined },
    { ...cover, source: "url" }, { ...cover, image: "private" },
    { ...upload, link }, { ...upload, file: undefined }, { ...upload, file: "https://example.test/image.png" },
    { ...upload, file: "/tmp/cover.png" }, { ...upload, file: "data:image/png;base64,AAAA" }, { ...upload, pixels: [0] },
    { ...save, requestId: "" }, { ...save, sceneJson: "{}" }, { action: "status", owner: id },
  ]) {
    expect(showcaseRequestSchema.safeParse(request).success).toBe(false);
    expect(() => parseScriptOutput({ kind: "edits", label: "x", steps: 0, batches: [], showcase: request })).toThrow();
  }
  await expect(run(ctx => rendering.showcaseRelease(ctx, { ...save, title: "" }))).rejects.toThrow(/title/);
});

it("refuses mixed or duplicate requests regardless of order", async () => {
  const release = (ctx: ScriptContext) => rendering.showcaseRelease(ctx, publish);
  const others: Array<(ctx: ScriptContext) => void> = [
    release,
    ctx => ctx.reviewActions(),
    ctx => branches.create(ctx, { name: "Option A" }),
    ctx => ctx.edit({ type: "create_level", levelId: "lvl-x", name: "X", elevationMm: 3000 }),
    ctx => ctx.render({ kind: "view", targetId: "v", label: "Plan" }),
    ctx => ctx.export({ target: "glb", scope: { kind: "model" }, label: "Sample" }),
  ];
  for (const other of others) {
    await expect(run(ctx => { release(ctx); other(ctx); })).rejects.toThrow(/separate layout/);
    await expect(run(ctx => { other(ctx); release(ctx); })).rejects.toThrow(/separate layout/);
  }
  await expect(run(release, "part")).rejects.toThrow(/separate layout/);
  await expect(run(release, "route")).rejects.toThrow(/separate layout/);
  const exportOnly = await run(ctx => ctx.export({ target: "glb", scope: { kind: "model" }, label: "Sample" }));
  expect(() => parseScriptOutput({ ...exportOnly, showcase: publish })).toThrow(/separate layout/);
  const branch = await run(ctx => branches.create(ctx, { name: "Option A" }));
  expect(() => parseScriptOutput({ ...branch, showcase: publish })).toThrow();
});

it("documents each operation and finds the release helper in the first three hits", () => {
  for (const words of ["publish showcase", "unpublish showcase", "withdraw release", "embed code",
    "company portfolio", "save private snapshot", "make public", "release status", "showcase iframe",
    "list on homepage", "show on homepage", "feature on homepage", "showcase cover", "showcase thumbnail", "cover image",
    "upload cover", "cover-upload", "custom showcase image"]) {
    expect(searchReference(words, 3).map(h => h.name)).toContain("rendering.showcaseRelease");
  }
  const example = kitExample("showcase-release");
  if (!example) throw new Error("Missing showcase-release");
  expect(example.source).toContain("host.cover-upload");
  expect(typeCheck(new Map([["/kit/bim-script.d.ts", kitDeclarations()], ["/ex/showcase-release.ts", example.source]]))).toEqual([]);
}, 120_000);
