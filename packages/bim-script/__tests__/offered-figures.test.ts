/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** People offered by name: a list is data, and a file is read only for somebody a script names. */
import { figureListSchema, PEOPLE, readFigureList } from "@permitzip/bim-library";
import { withPeople } from "@permitzip/bim-library/node";
import { avatarOf, meshFileDigestsIn } from "@permitzip/bim-kernel";
import { figuresFrom, OfferedFigures, type OfferedFile } from "../src/offered-figures";
import { listOf, offered, smallFigure } from "./support/small-figure";

const [reed, sedge] = [smallFigure(1700), smallFigure(1500)];
const read: string[] = [];
const files = (...kept: { info: { digest: string }; bytes: Uint8Array }[]) => ({ get: async (digest: string) => { read.push(digest); return kept.find((f) => f.info.digest === digest)?.bytes ?? null; } });
beforeEach(() => { read.length = 0; });

it("makes a part type for those a script names, reads only their files, and each once", async () => {
  const figures = new OfferedFigures([listOf(offered("firm.reed", reed), offered("firm.sedge", sedge))], files(reed, sedge));
  for (let i = 0; i < 2; i++) {
    const answer = await figures.partTypes(["firm.reed", "other.*"]);
    const definition = "partTypes" in answer ? answer.partTypes["firm.reed"] : undefined;
    expect(definition && meshFileDigestsIn(definition)).toEqual([reed.info.digest]);
    expect(definition).toMatchObject({ familyName: "Someone called firm.reed" });
  }
  expect(read).toEqual([reed.info.digest]);
  // One the model holds isn't read again.
  expect(await figures.partTypes(["firm.*"], () => true)).toEqual({ partTypes: {} });
  expect(read).toHaveLength(1);
});

it("says when somebody named can't be had, and leaves out one a pattern only matches", async () => {
  const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
  const figures = new OfferedFigures([listOf(offered("firm.reed", reed), offered("firm.sedge", sedge), offered("firm.wrong", smallFigure(1600)))], { get: async (digest) => (digest === reed.info.digest ? null : sedge.bytes) });
  expect(await figures.partTypes(["firm.reed"])).toEqual({ refused: expect.stringMatching(/firm\.reed.*doesn't have the file yet/) });
  expect(await figures.partTypes(["firm.wrong"])).toEqual({ refused: expect.stringMatching(/firm\.wrong.*isn't the file the list names/) });
  const some = await figures.partTypes(["firm.*"]);
  expect("partTypes" in some && Object.keys(some.partTypes)).toEqual(["firm.sedge"]);
  expect(log).toHaveBeenCalled();
  log.mockRestore();
});

it("gets files from a folder alone, from nowhere, or from those that come with MutinyBIM", async () => {
  const folder = { ...files(reed), list: async () => listOf(offered("firm.reed", reed)) };
  const [office] = PEOPLE.figures.filter((f) => f.id === "people.office-man");
  const has = async (figures: OfferedFigures, digest = "") => (await figures.file(digest))?.info.digest === digest;
  const only = await figuresFrom(folder), none = await figuresFrom(null), both = await figuresFrom(folder, withPeople(folder)), ours = await figuresFrom(null, withPeople());
  expect(await Promise.all([only, both].map((f) => has(f, reed.info.digest)))).toEqual([true, true]);
  expect(await Promise.all([only, none, both, ours].map((f) => has(f, office?.digest)))).toEqual([false, false, true, true]);
  expect(await none.partTypes(["people.office-man"])).toEqual({ refused: expect.stringMatching(/doesn't have the file yet/) });
});

it("takes the later of two lists for one id, and hands a model server only files it offers", async () => {
  const figures = new OfferedFigures([listOf(offered("people.guide", reed)), listOf(offered("people.guide", sedge))], files(reed, sedge));
  expect(figures.list.map((f) => f.digest)).toEqual([sedge.info.digest]);
  const kept: string[] = [];
  const keep = async (files: readonly OfferedFile[]) => { for (const f of files) { kept.push(f.digest); expect((await f.read()).length).toBe(f.size); } return null; };
  expect(await figures.bring([reed.info.digest, sedge.info.digest], keep)).toEqual(new Map([[sedge.info.digest, sedge.info]]));
  expect(kept).toEqual([sedge.info.digest]);
  expect(await figures.bring([sedge.info.digest], async () => "There is no room.")).toEqual({ refused: "There is no room." });
});

it("reads a list somebody wrote, and says what is wrong with one", () => {
  const list = listOf(offered("firm.reed", reed));
  expect(readFigureList(JSON.stringify(list), "our list")).toEqual(list);
  expect(() => readFigureList("{", "our list")).toThrow(/our list isn't JSON/);
  expect(() => readFigureList(JSON.stringify(listOf({ ...offered("firm.reed", reed), digest: "md5:0" })), "our list")).toThrow(/our list can't be read.*sha384/s);
  expect(figureListSchema.safeParse(listOf(offered("a.b", reed), offered("a.b", sedge))).success).toBe(false);
  // Hands are optional, and in plain colors.
  const handed = (hands: unknown) => figureListSchema.safeParse({ ...list, figures: [{ ...offered("firm.reed", reed), hands }] }).success;
  expect([handed({ hand: "#336633" }), handed({ hand: "#336633", sleeve: "#0c3c73", finish: "skin" }), handed({ hand: "green" }), handed({ hand: "#336633", sleeve: "url(x)" }), handed({})]).toEqual([true, true, false, false, false]);
});

it("refuses the whole batch if a previewed figure disappears or changes before save", async () => {
  for (const replacement of [null, sedge.bytes]) {
    let source: Uint8Array | null = reed.bytes;
    const figures = new OfferedFigures([listOf(offered("firm.reed", reed), offered("firm.sedge", sedge))], {
      get: async (digest) => digest === sedge.info.digest ? sedge.bytes : source,
    });
    expect(await figures.partTypes(["firm.reed"])).toHaveProperty(["partTypes", "firm.reed"]);
    source = replacement;
    let saves = 0;
    const result = await figures.bring([sedge.info.digest, reed.info.digest], async () => { saves++; return null; });
    expect(result).toEqual({ refused: expect.stringContaining("firm.reed") });
    expect(saves).toBe(0);
  }
});

describe("people to walk as", () => {
  const list = (everyday: readonly string[] | undefined, ...figures: ReturnType<typeof offered>[]) => ({ ...listOf(...figures), ...(everyday ? { everyday: [...everyday] } : {}) });

  it("offers a list's people to everyone who walks only when the list says who they are by default", async () => {
    const figures = new OfferedFigures([list(["firm.reed"], offered("firm.reed", reed)), list(undefined, offered("firm.sedge", sedge))], files(reed, sedge));
    expect(await figures.forWalks()).toEqual({ everyday: ["firm.reed"], figures: [{ id: "firm.reed", name: "Someone called firm.reed" }] });
    expect(await figures.lookFor("firm.sedge")).toBeNull();
    expect(await figures.lookFile("firm.sedge")).toBeNull();
    // A walk may name anybody.
    expect(await figures.lookFor("firm.sedge", true)).toMatchObject({ familyName: "Someone called firm.sedge" });
    expect((await figures.lookFile("firm.sedge", true))?.bytes).toEqual(sedge.bytes);
    expect(await figures.lookFor("firm.nobody", true)).toBeNull();
  });

  it("tells whoever walks what their hands are like, with the list and in the part type", async () => {
    const hands = { hand: "#336633", sleeve: "#224422", finish: "skin" } as const;
    const figures = new OfferedFigures([list(["firm.reed"], { ...offered("firm.reed", reed), hands }, offered("firm.sedge", sedge))], files(reed, sedge));
    expect((await figures.forWalks()).figures).toEqual([{ id: "firm.reed", name: "Someone called firm.reed", hands }, { id: "firm.sedge", name: "Someone called firm.sedge" }]);
    const worn = async (id: string) => { const definition = await figures.lookFor(id); return definition && avatarOf(definition)?.hands; };
    expect([await worn("firm.reed"), await worn("firm.sedge")]).toEqual([hands, undefined]);
  });

  it("lets a later list say who people are, none included", async () => {
    const ours = list(["firm.reed"], offered("firm.reed", reed));
    expect((await new OfferedFigures([ours, list(["firm.sedge"], offered("firm.sedge", sedge))], files(reed, sedge)).forWalks()).everyday).toEqual(["firm.sedge"]);
    expect(await new OfferedFigures([ours, list([])], files(reed)).forWalks()).toEqual({ everyday: [], figures: [{ id: "firm.reed", name: "Someone called firm.reed" }] });
  });

  it("offers nobody whose file an operator took away", async () => {
    const figures = new OfferedFigures([list(["firm.reed", "firm.sedge"], offered("firm.reed", reed), offered("firm.sedge", sedge))], files(sedge));
    expect(await figures.forWalks()).toEqual({ everyday: ["firm.sedge"], figures: [{ id: "firm.sedge", name: "Someone called firm.sedge" }] });
    expect(await figures.lookFile("firm.reed")).toBeNull();
  });

  it("reads each file once for many who start to walk together", async () => {
    const figures = new OfferedFigures([list(["firm.reed"], offered("firm.reed", reed))], files(reed));
    await Promise.all(Array.from({ length: 8 }, () => figures.forWalks()));
    expect(read).toHaveLength(1);
  });

  it("reads no file to say who there is where the store can say that it has one, and asks it once", async () => {
    const asked: string[] = [], stored = files(reed), has = async (digest: string) => { asked.push(digest); return await stored.get(digest) !== null; };
    const get = jest.fn(stored.get);
    const figures = new OfferedFigures([list(["firm.reed", "firm.sedge"], offered("firm.reed", reed), offered("firm.sedge", sedge))], { get, has });
    const answers = await Promise.all([figures.forWalks(), figures.forWalks()]);
    expect(answers.map(({ everyday }) => everyday)).toEqual([["firm.reed"], ["firm.reed"]]);
    expect([asked.length, get.mock.calls.length]).toEqual([2, 0]);
    // Whoever is seen is read, and checked.
    expect(await figures.lookFor("firm.reed")).not.toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("has people in work clothes for MutinyBIM's own", async () => {
    const { everyday, figures } = await (await figuresFrom(null, withPeople())).forWalks();
    expect(everyday).toEqual(["people.construction-woman", "people.construction-man", "people.vest-man"]);
    expect(figures).toHaveLength(PEOPLE.figures.length);
  });
});
