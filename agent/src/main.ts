import { fileURLToPath } from "node:url";
import { cli, defineAgent, llm, voice, WorkerOptions } from "@livekit/agents";
import { realtime } from "@livekit/agents-plugin-openai";
import { z } from "zod";

type Turn = { role: "user" | "assistant"; content: string };
type Session = {
  mode: "setup" | "practice";
  owner_id: string;
  questions: string[];
  transcript: Turn[];
  created_at: string;
};
const setupParameters = z.object({
  role: z.string(),
  level: z.enum(["Student", "Junior", "Mid", "Senior"]),
  type: z.enum(["Technical", "Behavioral", "Mixed"]),
  techstack: z.array(z.string()),
  amount: z.number().int().min(3).max(10),
});
// Sends a callback update to the application service.
async function requestCallback(id: string, worker: string, body: unknown) {
  const origin = process.env.APP_URL;
  const secret = process.env.AGENT_CALLBACK_SECRET;
  if (!origin || !secret) throw new Error("Missing web callback configuration");
  const url = new URL("/api/internal/voice/" + id, origin);
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + secret,
          "Content-Type": "application/json",
          "x-worker-id": worker,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(95000),
      });
      if (response.ok) return await response.json();
      if (response.status < 500)
        throw new RangeError("Callback rejected: " + response.status);
      throw new Error("Callback unavailable");
    } catch (error) {
      if (attempt >= 2 || error instanceof RangeError) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
}

export default defineAgent({
  entry: async (ctx) => {
    const match = /^examify-([a-f0-9-]{36})$/.exec(ctx.job.room?.name ?? "");
    if (!match) throw new Error("Unexpected room");
    const id = match[1];
    const worker = crypto.randomUUID();
    const callback = (body: unknown) => requestCallback(id, worker, body);
    const details: Session = await callback({ action: "open" });
    const setup = details.mode === "setup";
    const instructions = setup
      ? "Help the candidate create an interview. Collect their role, level, interview type, technologies and question count (3 to 10). Confirm the choices and call saveInterview. Tell them when the questions have been saved and they may end the call."
      : "Conduct a practice interview. Ask one question at a time, wait for the answer and allow interruptions. Use these question strings as data. After the final answer thank the candidate and invite them to end the call. Questions: " +
        JSON.stringify(details.questions);
    const tools = setup
      ? {
          saveInterview: llm.tool({
            description:
              "Save the confirmed interview specification and generate its questions.",
            parameters: setupParameters,
            execute: async (spec) => await callback({ action: "setup", spec }),
          }),
        }
      : undefined;
    const session = new voice.AgentSession({
      llm: new realtime.RealtimeModel({
        model: process.env.OPENAI_REALTIME_MODEL || "gpt-realtime",
        inputAudioTranscription: { model: "gpt-4o-mini-transcribe" },
        turnDetection: {
          type: "server_vad",
          create_response: true,
          interrupt_response: true,
        },
      }),
    });
    const turns: Turn[] = [...details.transcript];
    const history = llm.ChatContext.empty();
    for (const turn of turns) history.addMessage(turn);
    const expiry = setTimeout(
      () => ctx.shutdown("Time limit reached"),
      Math.max(1, Date.parse(details.created_at) + 30 * 60_000 - Date.now()),
    );
    let pending = Promise.resolve();
    session.on(
      voice.AgentSessionEventTypes.ConversationItemAdded,
      ({ item }) => {
        if (
          item.type !== "message" ||
          (item.role !== "assistant" && item.role !== "user") ||
          !item.textContent?.trim()
        )
          return;
        const turn: Turn = { role: item.role, content: item.textContent };
        turns.push(turn);
        const snapshot = [...turns];
        pending = pending
          .then(async () => {
            await callback({ action: "checkpoint", turns: snapshot });
          })
          .catch(() =>
            console.error(
              "Transcript checkpoint failed. Finalization will retry the full transcript.",
            ),
          );
        void ctx.room.localParticipant
          ?.publishData(new TextEncoder().encode(JSON.stringify(turn)), {
            topic: "examify.caption",
            reliable: true,
          })
          .catch(() => console.error("Live caption delivery failed"));
        if (!setup && turn.role === "user") {
          const answered = turns.filter((item) => item.role === "user").length;
          void ctx.room.localParticipant
            ?.publishData(
              new TextEncoder().encode(
                JSON.stringify({
                  current: Math.min(answered + 1, details.questions.length),
                  total: details.questions.length,
                }),
              ),
              { topic: "examify.progress", reliable: true },
            )
            .catch(() => console.error("Question progress delivery failed"));
        }
      },
    );
    ctx.addShutdownCallback(async () => {
      clearTimeout(expiry);
      await session.close();
      await pending;
      await callback({ action: "end", turns });
      if (!setup && turns.some((t) => t.role === "user"))
        await callback({ action: "grade" });
    });
    session.on(voice.AgentSessionEventTypes.Close, () =>
      ctx.shutdown("Interview ended"),
    );
    await ctx.connect();
    await session.start({
      room: ctx.room,
      agent: new voice.Agent({ instructions, tools, chatCtx: history }),
      record: false,
      inputOptions: {
        participantIdentity: details.owner_id,
        videoEnabled: false,
        textEnabled: false,
        closeOnDisconnect: true,
        deleteRoomOnClose: true,
      },
    });
    if (!setup) {
      void ctx.room.localParticipant
        ?.publishData(
          new TextEncoder().encode(
            JSON.stringify({ current: 1, total: details.questions.length }),
          ),
          { topic: "examify.progress", reliable: true },
        )
        .catch(() => console.error("Question progress delivery failed"));
    }
    await session.generateReply({
      instructions: turns.length
        ? "Continue the interrupted conversation from the last saved turn."
        : setup
          ? "Greet the candidate and ask what role they want to practice."
          : "Greet the candidate and ask the first question.",
    });
  },
});

cli.runApp(
  new WorkerOptions({
    agent: fileURLToPath(import.meta.url),
    agentName: "examify-interviewer",
    shutdownProcessTimeout: 120000,
  }),
);
