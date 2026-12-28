/** @jest-environment jsdom */
import { dayWords, mountMyModels, PICTURE_RETRY_MS } from "../client/my-models";

const tile = (find: string) => `<li data-find="${find}">${find}</li>`;
const page = `
  <style>#new-model:not(:target) { display: none }</style>
  <a data-new-model href="/models#new-model">New model</a>
  <div hidden data-find-box><input type="search"></div>
  <section data-find-section><ul id="models">
    <li id="new-model"><form>
      <input type="radio" name="start" value="blank" data-direct checked><input type="radio" name="start" value="template:t1">
      <p data-start-for="blank">Blank</p><p data-start-for="template:t1" hidden>Yours</p>
      <input name="name">
    </form></li>
    ${tile("Picnic pavilion")}${tile("Gym roof trusses Dana Whitfield")}
  </ul></section>
  <p hidden data-find-none></p>
  <section data-find-section id="templates">${tile("Office standard")}<a data-start="template:t1" href="/models?start=x#new-model">Start a model</a></section>
  <section id="new-template"><form>
    <input name="name">
    <select name="from"><option value="">Blank</option><option value="source">Existing</option></select>
    <select name="keeps"><option value="setup">Setup</option><option value="everything">Everything</option></select>
    <button type="reset">Cancel</button>
  </form></section>
  <a><img data-model-picture src="/models/m-1/picture"><span hidden data-no-picture>No drawing yet</span></a>
  <time data-day="relative" datetime="${new Date().toISOString()}">Dec 1</time>`;

const get = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const shown = () => [...document.querySelectorAll<HTMLElement>("[data-find]")].filter((item) => !item.hidden && !item.closest("section")?.hidden).map((item) => item.dataset.find);

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  location.hash = "";
  document.body.innerHTML = page;
  mountMyModels(document);
});

test("Find matches a model or its owner, and says when nothing does", () => {
  const box = get<HTMLInputElement>("[data-find-box] input");
  expect(get("[data-find-box]").hidden).toBe(false);
  const find = (words: string) => { box.value = words; box.dispatchEvent(new Event("input")); };
  find("dana");
  expect(shown()).toEqual(["Gym roof trusses Dana Whitfield"]);
  find("nowhere");
  expect(shown()).toEqual([]);
  expect(get("[data-find-none]").textContent).toContain("“nowhere”");
  find("");
  expect(shown()).toHaveLength(3);
  expect(get("[data-find-none]").hidden).toBe(true);
});

test("Start a model opens New model with that template chosen", () => {
  get("a[data-start]").click();
  expect(location.hash).toBe("#new-model");
  expect(get<HTMLInputElement>('input[value="template:t1"]').checked).toBe(true);
  expect(get('[data-start-for="template:t1"]').hidden).toBe(false);
  expect(get('[data-start-for="blank"]').hidden).toBe(true);
  // New model asks for no template, also while this one is open.
  get("a[data-new-model]").click();
  expect(get<HTMLInputElement>('input[value="blank"]').checked).toBe(true);
  // The sheet is open already. Find leaves it in view, and starting again shows the whole list.
  const box = get<HTMLInputElement>("[data-find-box] input");
  box.value = "nowhere";
  box.dispatchEvent(new Event("input"));
  expect(get("section").hidden).toBe(false);
  get("a[data-start]").click();
  expect(box.value).toBe("");
  expect(shown()).toHaveLength(3);
  expect(document.activeElement).toBe(get('input[name="name"]'));
});

test("cancel clears the template name, source and copy choice before reopening", () => {
  location.hash = "new-template";
  const form = get<HTMLFormElement>("#new-template form");
  const name = get<HTMLInputElement>("#new-template input");
  const source = get<HTMLSelectElement>("#new-template select[name=from]");
  const keeps = get<HTMLSelectElement>("#new-template select[name=keeps]");
  name.value = "Internal";
  source.value = "source";
  keeps.value = "everything";
  get<HTMLButtonElement>("#new-template button").click();
  expect(location.hash).toBe("#templates");
  location.hash = "new-template";
  expect(Object.fromEntries(new FormData(form))).toEqual({ name: "", from: "", keeps: "setup" });
});

test("a missing starting point stays visible until an explicit choice", () => {
  document.body.innerHTML = page.replace(" checked>", ">").replace("<p data-start-for=", '<p data-start-for="">Choose again</p><p data-start-for=');
  mountMyModels(document);
  const warning = get('[data-start-for=""]');
  expect(warning.hidden).toBe(false);
  expect(get('[data-start-for="blank"]').hidden).toBe(true);
  get<HTMLInputElement>('input[value="blank"]').click();
  expect(warning.hidden).toBe(true);
  expect(get('[data-start-for="blank"]').hidden).toBe(false);
});

test("a sheet that closes forgets what was chosen in it", async () => {
  const moved = () => new Promise((done) => window.addEventListener("hashchange", done, { once: true }));
  let opened = moved();
  get("a[data-start]").click();
  await opened;
  expect(get<HTMLInputElement>('input[value="template:t1"]').checked).toBe(true);
  get<HTMLInputElement>('input[name="name"]').value = "Next job";
  opened = moved();
  location.hash = "#new-template";
  await opened;
  expect(get<HTMLInputElement>('input[name="name"]').value).toBe("");
  expect(get<HTMLInputElement>('input[value="blank"]').checked).toBe(true);
  expect([get('[data-start-for="blank"]').hidden, get('[data-start-for="template:t1"]').hidden]).toEqual([false, true]);
});

test("a picture still being drawn shows once it is ready", () => {
  jest.useFakeTimers();
  const asked: { src: string; onload: () => void }[] = [];
  const Real = globalThis.Image;
  globalThis.Image = class { src = ""; onload = () => {}; constructor() { asked.push(this); } } as unknown as typeof Image;
  try {
    const img = get<HTMLImageElement>("img");
    img.dispatchEvent(new Event("error"));
    expect([img.hidden, get("[data-no-picture]").hidden]).toEqual([true, false]);
    jest.advanceTimersByTime(PICTURE_RETRY_MS[0]!);
    expect(asked).toHaveLength(1);
    asked[0]!.onload();
    img.dispatchEvent(new Event("load"));
    expect([img.hidden, get("[data-no-picture]").hidden]).toEqual([false, true]);
    expect(img.src).toContain("/models/m-1/picture?");
  } finally {
    globalThis.Image = Real;
    jest.useRealTimers();
  }
});

test("dates are the reader's own days", () => {
  const now = new Date(2026, 11, 28, 0, 30);
  expect(dayWords(new Date(2026, 11, 28, 0, 5).toISOString(), true, now)).toBe("Today");
  expect(dayWords(new Date(2026, 11, 27, 23, 50).toISOString(), true, now)).toBe("Yesterday");
  expect(dayWords(new Date(2026, 11, 26).toISOString(), true, now)).toBe("Dec 26");
  expect(dayWords(new Date(2025, 11, 26).toISOString(), true, now)).toBe("Dec 26, 2025");
  expect(get("time").textContent).toBe("Today");
});
