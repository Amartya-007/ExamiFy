import assert from "node:assert/strict";
import test from "node:test";
import { encodeCsv } from "../components/admin/csv";

test("admin CSV exports protect text formulas and keep typed numeric values", () => {
  assert.equal(
    encodeCsv(
      ["Name", "Balance"],
      [
        ["=name", -9],
        [" \t+name", 10],
        ["\u200B@name", 1],
        ["－name", 0],
      ],
    ),
    "Name,Balance\r\n'=name,-9\r\n' \t+name,10\r\n'\u200B@name,1\r\n'－name,0",
  );
  assert.equal(
    encodeCsv(["Value"], [["-9"], ["\tName"], ["\rName"], ["\nName"]]),
    "Value\r\n'-9\r\n'\tName\r\n\"'\rName\"\r\n\"'\nName\"",
  );
});

test("admin CSV uses standard row breaks and quotes commas, quotes and multiline cells", () => {
  assert.equal(
    encodeCsv(
      ["Name", "Note", "Empty", "Blank"],
      [['李, "Lisa"', "one\rtwo\nthree", null, undefined]],
    ),
    'Name,Note,Empty,Blank\r\n"李, ""Lisa""","one\rtwo\nthree",,',
  );
});
