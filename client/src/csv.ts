const FORMULA_PREFIX = /^[\s]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/;

export function csvCell(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (FORMULA_PREFIX.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

// Only templates with the encoding header decode cells that start with "~".
export function templateNetid(value: string): string {
  return value.startsWith("~") || value !== value.trim() || FORMULA_PREFIX.test(value)
    ? "~" + encodeURIComponent(value)
    : value;
}
