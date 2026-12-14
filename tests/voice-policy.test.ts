import test from "node:test";
import assert from "node:assert/strict";
import { voiceProvider, recentHistory } from "../agent/src/voice-policy";

test("an explicit voice provider never falls through to another recipient", () => {
  const keys = { GEMINI_API_KEY: "fixture" };
  assert.throws(() => voiceProvider({ ...keys, VOICE_AI_PROVIDER: "openai" }));
  assert.throws(() => voiceProvider({ ...keys, VOICE_AI_PROVIDER: "typo" }));
  assert.equal(voiceProvider(keys), "gemini");
  assert.equal(voiceProvider({ ...keys, OPENAI_API_KEY: "fixture" }), "openai");
});

test("reconnect preserves the newest complete turns within a UTF-8 byte budget", () => {
  const turns = [
    { role: "assistant", content: "Old question" },
    { role: "user", content: "🎤" },
  ];
  const bytes = Buffer.byteLength(JSON.stringify(turns[1]));
  assert.deepEqual(recentHistory(turns, bytes), turns.slice(1));
  assert.deepEqual(recentHistory(turns, bytes - 1), []);
  assert.equal(turns.length, 2);
});
