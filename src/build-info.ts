/**
 * Which build this is: the version, the commit and when it was built, all
 * stamped by vite.config.ts at build time. Shown in Skipan → Diagnostics and
 * the first line of what Copy gives, so a pasted log says which version it
 * came from (Spec: DIA-4).
 */

/** "Varg 0.5.6 · a1b2c3d · 29 Nov, 17:15". */
export function buildLabel(): string {
  const when = new Date(__VARG_BUILT_AT__);
  const date = Number.isNaN(when.getTime())
    ? ""
    : ` · ${when.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  return `Varg ${__VARG_VERSION__} · ${__VARG_BUILD__}${date}`;
}
