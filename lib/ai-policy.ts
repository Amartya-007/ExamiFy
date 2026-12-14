import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import examplePolicy from "./ai-policy.example.json";
import { HttpError } from "./http";

let localPolicy: unknown = examplePolicy;
if (process.env.NODE_ENV !== "production" && process.env.VERCEL_ENV !== "production") {
  try {
    const file = join(process.cwd(), "lib", "ai-policy.local.json");
    localPolicy = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // The local override is optional. Keep the example defaults when it cannot be loaded.
  }
}

export type Provider = "openai" | "gemini";
const positive = z.int().positive().max(1e12);
const rate = z.number().positive().max(10000);
export const modelName = z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/);
const provider = z.strictObject({
  rpm: positive.max(100000),
  concurrency: positive.max(10000),
  text: z
    .strictObject({ model: modelName, input: rate, output: rate, cached: rate })
    .refine((v) => v.cached <= v.input)
    .optional(),
  voice: z.strictObject({ model: modelName, minute: positive.max(1e9) }).optional(),
});
const policy = z.strictObject({
  version: modelName.max(64),
  enabled: z.boolean(),
  fallback: z.boolean(),
  day: positive,
  month: positive,
  userDay: positive,
  userMonth: positive,
  providers: z.strictObject({ openai: provider.optional(), gemini: provider.optional() }),
  maxInputBytes: z.int().min(4096).max(128000).default(64000),
  maxOutputTokens: z.int().min(512).max(8192).default(4096),
  voiceOutputTokens: z.int().min(128).max(4096).default(1024),
  timeoutMs: z.int().min(1000).max(30000).default(25000),
});
export type AiPolicy = z.infer<typeof policy>;

export function aiPolicy(): AiPolicy {
  try {
    const raw = process.env.AI_POLICY_JSON;
    if (!raw && (process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production"))
      throw Error();
    const parsed = policy.parse(raw ? JSON.parse(raw) : localPolicy);
    if (!raw) {
      // Preserve existing local model overrides. Custom models need owner-supplied rates in production.
      const { openai, gemini } = parsed.providers;
      if (openai?.text && process.env.OPENAI_TEXT_MODEL)
        openai.text.model = modelName.parse(process.env.OPENAI_TEXT_MODEL);
      if (gemini?.text && process.env.GEMINI_TEXT_MODEL)
        gemini.text.model = modelName.parse(process.env.GEMINI_TEXT_MODEL);
    }
    return parsed;
  } catch {
    throw new HttpError(503, "AI configuration is unavailable.", "AI_CONFIGURATION");
  }
}
export function activeAiPolicy() {
  const config = aiPolicy();
  if (!config.enabled) throw new HttpError(503, "AI is temporarily paused.", "AI_PAUSED");
  return config;
}
