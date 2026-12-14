export function voiceProvider(env: Record<string, string | undefined>) {
  const provider = env.VOICE_AI_PROVIDER || (env.OPENAI_API_KEY ? "openai" : "gemini");
  if (provider === "openai" && env.OPENAI_API_KEY?.trim()) return provider;
  if (provider === "gemini" && env.GEMINI_API_KEY?.trim()) return provider;
  throw new Error("Voice provider configuration unavailable.");
}

export function recentHistory<T extends { role: string; content: string }>(
  turns: T[],
  available: number,
) {
  let start = turns.length;
  while (start > 0 && (available -= Buffer.byteLength(JSON.stringify(turns[start - 1]))) >= 0)
    start--;
  return turns.slice(start);
}
