/**
 * Dates as text, fast. `toLocaleDateString` builds a new formatter on every
 * call, which costs as much as the rest of a row's render: the Saga's Log
 * called it twice a row and once per entry for its months. One formatter
 * per locale and style, made once and kept.
 */
const cache = new Map<string, Intl.DateTimeFormat>();

/** The shared formatter for a locale (undefined: the phone's) and options. */
export function dateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ""}|${JSON.stringify(options)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    cache.set(key, f);
  }
  return f;
}

/** A date formatted with the shared formatter. */
export function formatDateWith(d: Date | number, locale: string | undefined, options: Intl.DateTimeFormatOptions): string {
  return dateFormat(locale, options).format(d);
}
