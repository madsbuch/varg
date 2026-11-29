/**
 * Keeps Mímir's answer running with another app on screen (Spec:
 * counsel.AGT-5): in the Android app, a foreground service holds the process
 * out of Android's cache freezer while an answer runs (AnswerService in
 * plugins/varg-system), so the request to OpenRouter does not die with it.
 * Elsewhere nothing freezes a background app, and this does nothing.
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../db/persistence";
import { errorText } from "./http";

const onAndroid = () => isTauri() && /Android/i.test(navigator.userAgent);

/** Work holding the service now: an answer and a document being read can overlap. */
let holders = 0;

/**
 * Work started (true) or ended: an answer, or a document being read. The
 * service runs while any holds it. Resolves to why it could not start, or null.
 */
export async function holdAnswer(active: boolean): Promise<string | null> {
  holders = Math.max(0, holders + (active ? 1 : -1));
  if (!onAndroid()) return null;
  // Another still holds it: it stays up.
  if (!active && holders > 0) return null;
  try {
    await invoke("plugin:varg-system|answer_service", { active });
    return null;
  } catch (e) {
    return active ? errorText(e) : null;
  }
}
