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

/** An answer started (true) or ended. Resolves to why the service could not start, or null. */
export async function holdAnswer(active: boolean): Promise<string | null> {
  if (!onAndroid()) return null;
  try {
    await invoke("plugin:varg-system|answer_service", { active });
    return null;
  } catch (e) {
    return active ? errorText(e) : null;
  }
}
