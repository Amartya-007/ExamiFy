import assert from "node:assert/strict";
import test from "node:test";
import { calculateDayStreak } from "../lib/dashboard";

test("day streak counts consecutive UTC practice dates through today or yesterday", () => {
  const now = new Date("2026-11-26T12:00:00.000Z");
  assert.equal(
    calculateDayStreak(
      new Set(["2026-11-26", "2026-11-25", "2026-11-24"]),
      now,
    ),
    3,
  );
  assert.equal(
    calculateDayStreak(new Set(["2026-11-25", "2026-11-24"]), now),
    2,
  );
  assert.equal(
    calculateDayStreak(new Set(["2026-11-26", "2026-11-24"]), now),
    1,
  );
});
