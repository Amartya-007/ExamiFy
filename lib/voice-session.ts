import { cryptoReadiness } from "./security/crypto";
import { HttpError } from "./http";
import { AccessToken } from "livekit-server-sdk";
import { RoomConfiguration, TrackSource } from "@livekit/protocol";
import { privilegedDb } from "./db";
import { required } from "./env";
import { releaseCredit, reserveCredit } from "./credits";
import { interviewCost } from "./billing/config";
import { activeAiPolicy } from "./ai-policy";

// Creates a server-side voice session for an interview.
export async function createVoiceSession(
  owner: string,
  mode: "setup" | "practice",
  interviewId: string | null,
  questions: string[],
) {
  const policy = activeAiPolicy();
  if (!cryptoReadiness().data.configured)
    throw new HttpError(503, "Voice is temporarily unavailable.");
  const size = Buffer.byteLength(JSON.stringify(questions));
  if (size + 2048 > policy.maxInputBytes)
    throw new Error("Voice context exceeds the configured limit.");
  const url = required("LIVEKIT_URL");
  const id = crypto.randomUUID();
  const room = `examify-${id}`;
  const token = new AccessToken(required("LIVEKIT_API_KEY"), required("LIVEKIT_API_SECRET"), {
    identity: owner,
    ttl: "5m",
  });
  token.addGrant({
    room,
    roomJoin: true,
    canPublish: true,
    canPublishSources: [TrackSource.MICROPHONE],
    canSubscribe: true,
    canPublishData: false,
  });
  token.roomConfig = new RoomConfiguration({
    agents: [{ agentName: process.env.LIVEKIT_AGENT_NAME || "examify-interviewer" }],
    maxParticipants: 2,
  });
  const jwt = await token.toJwt();
  // Setup calls are free; a practice interview costs credits per question.
  await reserveCredit(
    owner,
    id,
    "voice",
    mode === "practice" ? interviewCost(questions.length) : 0,
  );
  try {
    const { error } = await privilegedDb().from("attempts").insert({
      id,
      owner_id: owner,
      mode,
      interview_id: interviewId,
      questions,
    });
    if (error) throw error;
  } catch (error) {
    await releaseCredit(id);
    throw error;
  }
  return { id, url, token: jwt };
}
