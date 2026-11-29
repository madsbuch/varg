/**
 * Is the on-screen keyboard up? The WebView shrinks to make room for it
 * (Android's adjustResize), but the page is not told why, so this is read
 * from what it can see: a text field has the focus, and the visible height
 * has dropped well below what it is without a keyboard. While it is up,
 * `<html data-keyboard="open">` lets the layout give its room to what is
 * being typed: the tab bar steps aside, and Mímir's composer sits right on
 * the keyboard.
 */

/** Below this share of the full height, a focused text field means a keyboard. */
const SHRUNK = 0.8;

export function keyboardOpen(typing: boolean, height: number, fullHeight: number): boolean {
  return typing && fullHeight > 0 && height < fullHeight * SHRUNK;
}

function typingInto(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
  if (el instanceof HTMLInputElement) {
    return !el.disabled && !el.readOnly && !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes(el.type);
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

/** Watch for the keyboard for the app's life. */
export function watchKeyboard(): void {
  if (typeof window === "undefined") return;
  let full = 0;
  let width = window.innerWidth;
  const update = () => {
    const height = window.visualViewport?.height ?? window.innerHeight;
    // A turned phone has another full height: start again from this one.
    if (window.innerWidth !== width) {
      width = window.innerWidth;
      full = 0;
    }
    const typing = typingInto(document.activeElement);
    // The full height is learnt while no keyboard can be up.
    if (!typing || full === 0) full = Math.max(full, height, typing ? 0 : window.innerHeight);
    const open = keyboardOpen(typing, height, full);
    if (open) document.documentElement.dataset["keyboard"] = "open";
    else document.documentElement.removeAttribute("data-keyboard");
  };
  window.visualViewport?.addEventListener("resize", update);
  window.addEventListener("resize", update);
  document.addEventListener("focusin", update);
  // Focus moves after focusout: read where it went.
  document.addEventListener("focusout", () => { setTimeout(update, 0); });
  update();
}
