/** @mutinybim-bare-kernel Which keys a walk leaves to whoever is typing. */
import * as THREE from "three";
import { GameWalkController } from "../src/game-walk";
import { isTyping } from "../src/walk-keys";
import { WalkUse, type WalkParts } from "../src/walk-use";
import type { WalkPrompt } from "../src/walk-play";

function focus(html: string): Element {
  document.body.innerHTML = html;
  const el = document.body.querySelector("[data-here]");
  if (!el) throw new Error("nothing to focus");
  return el;
}
const press = (el: Element, code: string) => el.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true }));

const TYPING = [
  ["an input", "<input data-here>"],
  ["a textarea", "<textarea data-here></textarea>"],
  ["a contenteditable", "<div contenteditable><b data-here>text</b></div>"],
  ["a role=textbox", '<div role="textbox" data-here></div>'],
] as const;
const NOT = [
  ["a focused button", "<button data-here>Avatar</button>"],
  ["plain page", "<div data-here></div>"],
  ["what an editable part sets apart", '<div contenteditable="true"><span contenteditable="false" data-here></span></div>'],
] as const;

/** Whether W walks and E uses what is faced, pressed there. */
function heard(el: Element) {
  const camera = new THREE.PerspectiveCamera();
  const walk = new GameWalkController();
  walk.start(camera, null, () => []);
  const prompt: WalkPrompt = { partId: "p", interactionId: "leaf", name: "Leaf", action: "Open", at: new THREE.Vector3() };
  const parts: WalkParts = { facing: () => prompt, use: jest.fn(() => ({ prompt, state: 1 })), receive: () => false };
  const use = new WalkUse(new THREE.Scene(), camera, document.createElement("canvas"), () => true, jest.fn(), parts);
  press(el, "KeyW");
  press(el, "KeyE");
  const out = { walks: walk.steering().throttle === 1, uses: jest.mocked(parts.use).mock.calls.length > 0 };
  use.dispose();
  walk.stop();
  return out;
}

beforeEach(() => { jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null); });
afterEach(() => { document.body.innerHTML = ""; jest.restoreAllMocks(); });

it.each(TYPING)("leaves letters to %s", (_name, html) => {
  const el = focus(html);
  expect(isTyping(el)).toBe(true);
  expect(heard(el)).toEqual({ walks: false, uses: false });
});

it.each(NOT)("walks and uses with %s in focus", (_name, html) => {
  const el = focus(html);
  expect(isTyping(el)).toBe(false);
  expect(heard(el)).toEqual({ walks: true, uses: true });
});

it("is nobody typing when a key goes to the window", () => {
  expect(isTyping(window)).toBe(false);
  expect(isTyping(null)).toBe(false);
});
