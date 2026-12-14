import { z } from "zod";
import { privilegedDb } from "./db";
import { HttpError } from "./http";
import type { AiPolicy, Provider } from "./ai-policy";

export const usageSchema = z
  .object({
    input: z.int().min(0).max(1e8),
    output: z.int().min(0).max(1e8),
    cached: z.int().min(0).max(1e8).default(0),
  })
  .refine((v) => v.cached <= v.input);
export type Usage = z.infer<typeof usageSchema>;
export type AiOperation = { owner: string; credit: string; signal?: AbortSignal };
export type Outcome = "success" | "invalid" | "failed" | "throttled" | "cancelled" | "timeout";
export function estimate(usage: Usage, prices: { input: number; output: number; cached: number }) {
  return Math.ceil(
    (usage.input - usage.cached) * prices.input +
      usage.cached * prices.cached +
      usage.output * prices.output,
  );
}
export function unavailable() {
  return new HttpError(503, "AI is temporarily unavailable. Try again later.", "AI_UNAVAILABLE");
}
export async function admit(
  config: AiPolicy,
  operation: AiOperation,
  request: string,
  purpose: "questions" | "grading" | "voice",
  provider: Provider,
  model: string,
  reserve: number,
) {
  const settings = config.providers[provider];
  if (!settings || !config.enabled) throw unavailable();
  const { day, month, userDay, userMonth } = config;
  const { data, error } = await privilegedDb().rpc("admit_ai_provider", {
    p_owner: operation.owner,
    p_credit: operation.credit,
    p_request: request,
    p_purpose: purpose,
    p_provider: provider,
    p_model: model,
    p_version: config.version,
    p_reserve: reserve,
    p_limits: {
      day,
      month,
      userDay,
      userMonth,
      rpm: settings.rpm,
      concurrency: settings.concurrency,
    },
  });
  if (error) throw unavailable();
  switch (data?.status) {
    case "ok":
      return data.job;
    case "busy":
    case "cooldown":
      throw new HttpError(429, "AI is busy. Try again later.", "AI_BUSY");
    case "budget":
      throw new HttpError(429, "AI spending limit reached. Try again later.", "AI_LIMIT");
    case "invalid":
    case "duplicate":
      throw new HttpError(409, "AI request is no longer active.");
    default:
      throw unavailable();
  }
}

export async function finishProvider(
  request: string,
  credit: string,
  outcome: Outcome,
  usage?: Usage,
  amount?: number,
  backoff = 0,
) {
  const { data, error } = await privilegedDb().rpc("finish_ai_provider", {
    p_request: request,
    p_credit: credit,
    p_outcome: outcome,
    p_input: usage?.input ?? null,
    p_output: usage?.output ?? null,
    p_cached: usage?.cached ?? null,
    p_estimate: amount ?? null,
    p_backoff: backoff,
  });
  // An ambiguous write leaves the full reservation in the budget. Never retry generation here.
  if (error || data !== true) throw unavailable();
}
