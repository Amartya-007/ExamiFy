import { AccessToken } from "livekit-server-sdk";
import { RoomConfiguration, TrackSource } from "@livekit/protocol";
import { privilegedDb } from "./db";
import { required } from "./env";
import { reserveUse } from "./practice";

// Creates a server-side voice session for an interview.
export async function createVoiceSession(
  owner: string,
  mode: "setup" | "practice",
  interviewId: string | null,
  questions: string[],
) {
  const url = required("LIVEKIT_URL");
  const id = crypto.randomUUID();
  const room = `examify-${id}`;
  const token = new AccessToken(
    required("LIVEKIT_API_KEY"),
    required("LIVEKIT_API_SECRET"),
    {
      identity: owner,
      ttl: "5m",
    },
  );
  token.addGrant({
    room,
    roomJoin: true,
    canPublish: true,
    canPublishSources: [TrackSource.MICROPHONE],
    canSubscribe: true,
    canPublishData: false,
  });
  token.roomConfig = new RoomConfiguration({
    agents: [{ agentName: "examify-interviewer" }],
    maxParticipants: 2,
  });
  const jwt = await token.toJwt();
  await reserveUse(owner, "voice");
  const { error } = await privilegedDb().from("attempts").insert({
    id,
    owner_id: owner,
    mode,
    interview_id: interviewId,
    questions,
  });
  if (error) throw error;
  return { id, url, token: jwt };
}
