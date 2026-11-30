type Cell = string | number | null | undefined;

function encodeCell(value: Cell) {
  if (value == null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";

  // Some spreadsheet importers trim controls and whitespace before testing for formulas.
  const text =
    /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(value) || /^[\t\r\n]/.test(value)
      ? "'" + value
      : value;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function encodeCsv(header: readonly string[], rows: readonly (readonly Cell[])[]) {
  return [header, ...rows].map((row) => row.map(encodeCell).join(",")).join("\r\n");
}

export function downloadCsv(filename: string, header: string[], rows: Cell[][]) {
  const text = encodeCsv(header, rows);
  const url = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
