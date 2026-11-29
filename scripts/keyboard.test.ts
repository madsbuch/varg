/** The on-screen keyboard, as the page can tell it (lib/keyboard.ts). */
import { expect, test } from "bun:test";
import { keyboardOpen } from "../src/lib/keyboard";

test("a focused text field and a much shorter view mean the keyboard is up", () => {
  expect(keyboardOpen(true, 520, 948)).toBe(true);
  // Not typing: a short window is just a short window.
  expect(keyboardOpen(false, 520, 948)).toBe(false);
  // Typing, but the view barely moved (a toolbar, the URL bar): no keyboard.
  expect(keyboardOpen(true, 900, 948)).toBe(false);
  // Nothing learnt yet: never guess.
  expect(keyboardOpen(true, 520, 0)).toBe(false);
});
