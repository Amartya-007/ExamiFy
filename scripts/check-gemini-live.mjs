import { createRequire } from "node:module";

// Isolate provider WebSocket health from room transport and application persistence.
const require = createRequire(new URL("../agent/package.json", import.meta.url));
const { GoogleGenAI } = require("@google/genai");
if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required");
const deadline = setTimeout(() => {
  console.error("Gemini Live WebSocket probe timed out before a complete reply.");
  process.exit(1);
}, 30000);
let session;
try {
  if (process.argv.includes("--sdk")) {
    const { voice, initializeLogger } = require("@livekit/agents");
    const { realtime } = require("@livekit/agents-plugin-google");
    initializeLogger({ pretty: false, level: "info" });
    session = new voice.AgentSession({
      llm: new realtime.RealtimeModel({
        apiKey: process.env.GEMINI_API_KEY,
        model: process.env.GEMINI_REALTIME_MODEL || "gemini-3.8-live",
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      }),
    });
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, () =>
      console.log("LiveKit SDK conversation item received."),
    );
    await session.start({
      agent: new voice.Agent({
        instructions: "Say hello in one short sentence.",
      }),
      record: false,
    });
    const handle = session.generateReply({
      instructions: "Greet the candidate.",
    });
    await handle.waitForPlayout();
    console.log("LiveKit SDK realtime greeting completed.");
  } else {
    const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    let resolveReply;
    let rejectReply;
    const reply = new Promise((resolve, reject) => {
      resolveReply = resolve;
      rejectReply = reject;
    });
    session = await client.live.connect({
      model: process.env.GEMINI_REALTIME_MODEL || "gemini-3.8-live",
      config: { responseModalities: ["AUDIO"], outputAudioTranscription: {} },
      callbacks: {
        onopen: () => console.log("Gemini Live WebSocket opened."),
        onmessage: (message) => {
          if (message.setupComplete) console.log("Gemini Live setup accepted.");
          if (message.serverContent?.turnComplete) resolveReply();
        },
        onerror: () => rejectReply(new Error("Gemini Live WebSocket error")),
        onclose: (event) => {
          if (event.code !== 1000)
            rejectReply(new Error(`Gemini Live closed with code ${event.code}`));
        },
      },
    });
    await session.sendClientContent({
      turns: [{ role: "user", parts: [{ text: "Say hello in one short sentence." }] }],
      turnComplete: true,
    });
    await reply;
    console.log("Gemini Live provider reply completed.");
  }
} finally {
  await session?.close();
  clearTimeout(deadline);
}
