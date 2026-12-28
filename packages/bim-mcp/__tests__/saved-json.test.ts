/** @jest-environment node */
import fs, { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readInsideSavedJson, readSavedJson, type JsonSplit } from "../src/render/saved-json";

/** A saved file is read a piece at a time, wherever a read happens to end, with the result of parsing it whole. */
let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-saved-json-"));
  file = path.join(dir, "saved.json");
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const split: JsonSplit = { host: { main: { history: {} }, copies: { "*": {} } } };
const CHUNKS = [1, 2, 3, 7, 64, 1 << 20];

const texts = [
  `{"format":"f","host":{"main":{"head":{"a":"\\\\","b":"q\\"}]"},"history":[{"n":1},2,"three",[4,[5]],null,true,-1.5e-7]},"registry":{},"copies":{"m~1":[{"x":"é✔😀\\u00e9"}],"2":[],"1":[{}]}},"rest":[]}`,
  ` {\n "host" : { "main" : { "history" : [ 1 , 2 ] } , "copies" : { } } ,\t"n" : 12 } \r\n`,
  `{"host":{"copies":{"__proto__":[1],"a":[2],"a":[3]},"main":null},"__proto__":{"x":1}}`,
  `{"modelId":"bare","elements":{"a":{"id":"a"}}}`,
  `[1,{"a":[]}]`, `{}`, `[]`, `"text \\\\"`, `12`, `null`,
];

test.each(texts)("reads what JSON.parse reads: %s", async (text) => {
  await writeFile(file, text);
  const whole: unknown = JSON.parse(text);
  for (const chunkBytes of CHUNKS) {
    const read = await readSavedJson(file, split, { chunkBytes });
    expect(read).toEqual(whole);
    // The order of the keys too, and "__proto__" as an ordinary key.
    expect(JSON.stringify(read)).toBe(JSON.stringify(whole));
  }
});

const model = { elements: { a: { id: "a" } } };
test.each([
  { name: "a bare model", saved: model, first: model.elements },
  { name: "an empty history", saved: { host: { main: { head: model, history: [] }, copies: {} } }, first: model },
  { name: "a first change", saved: { host: { main: { head: model, history: [{ change: 1 }] } } }, first: model },
])("a memory check can stop after the first piece with $name", async ({ saved, first }) => {
  await writeFile(file, JSON.stringify(saved));
  const seen: unknown[] = [];
  const full = new Error("no room");
  await expect(readSavedJson(file, split, {
    piece: (value) => { seen.push(value); return value; },
    between: async () => { throw full; },
  })).rejects.toBe(full);
  expect(seen).toEqual([first]);
});

test("discarded lists retain their keys but still validate every record and the enclosing file", async () => {
  const saved = { host: { main: { head: model, history: [{ n: 1 }, { n: 2 }] }, copies: { alt: [{ n: 3 }] } } };
  const options = { chunkBytes: 2, discard: (key: string) => key === "history" || key === "copies" };
  const text = JSON.stringify(saved);
  await writeFile(file, text);
  expect(await readSavedJson(file, split, options)).toStrictEqual({ host: { main: { head: model, history: undefined }, copies: undefined } });
  for (const broken of [text.slice(0, -1), text.replace('":2}', '":}'), text.replace('":3}', '":}')]) {
    await writeFile(file, broken);
    await expect(readSavedJson(file, split, options)).rejects.toThrow(SyntaxError);
  }
});

test("refuses a file cut short anywhere, and one with anything wrong in it", async () => {
  const text = texts[0]!;
  const bytes = Buffer.from(text);
  for (let end = 0; end < bytes.length; end += 1) {
    await writeFile(file, bytes.subarray(0, end));
    await expect(readSavedJson(file, split, { chunkBytes: 16 })).rejects.toThrow(SyntaxError);
  }
  for (const wrong of [`${text}{}`, `${text},`, `{"host":{"main":{"history":[1 2]}}}`, `{"host":{"main":{"history":[1,]}}}`, `{"host":{"copies":{}},}`, `{"host" 1}`, `{host:1}`, `{"host":}`, `{"host":[1}`, `{"n":tru}`, `{"n":{"a":[1}]}`]) {
    await writeFile(file, wrong);
    expect(() => JSON.parse(wrong)).toThrow(SyntaxError);
    await expect(readSavedJson(file, split)).rejects.toThrow(SyntaxError);
  }
});

test("finds the one value asked for, and reads nothing after it", async () => {
  const inside = ["host", "main", "head"];
  await writeFile(file, `{"format":"}{","host":{"copies":[{"main":0}],"main":{"head":{"modelId":"m"},"history":[ this is never reached`);
  for (const chunkBytes of CHUNKS) expect(await readInsideSavedJson(file, inside, chunkBytes)).toEqual({ modelId: "m" });
  await writeFile(file, `{"modelId":"bare","elements":{}}`);
  expect(await readInsideSavedJson(file, inside)).toEqual({ modelId: "bare", elements: {} });
  expect(await readInsideSavedJson(file, [])).toEqual({ modelId: "bare", elements: {} });
  await writeFile(file, `{"host":{"main":{}}}`);
  expect(await readInsideSavedJson(file, inside)).toBeUndefined();
});

test("a first save during a bare model read leaves that read on the original file", async () => {
  const bare = { modelId: "m", revision: 0, elements: {} };
  const head = { ...bare, revision: 1 };
  const inside = ["host", "main", "head"];
  const next = path.join(dir, "next.json");
  await writeFile(file, JSON.stringify(bare));
  await writeFile(next, JSON.stringify({ host: { main: { head } } }));
  const open = fs.open;
  const opening = jest.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    const handle = await open(...args);
    await rename(next, file);
    return handle;
  });
  try {
    expect(await readInsideSavedJson(file, inside, 3)).toEqual(bare);
  } finally { opening.mockRestore(); }
  expect(await readInsideSavedJson(file, inside)).toEqual(head);
});
