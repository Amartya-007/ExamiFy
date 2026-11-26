import { RoomServiceClient } from "livekit-server-sdk";
import { required } from "./env";
import { privilegedDb } from "./db";
import { HttpError } from "./http";

// A worker may die after a durable checkpoint. Never seal a room with participants.
// Recovers state for an incomplete interview attempt.
export async function recoverAttempt(
  id: string,
  owner: string,
  lastActivity: string,
) {
  if (Date.now() - Date.parse(lastActivity) < 90000)
    throw new HttpError(
      409,
      "The worker is finalizing. Check again in 90 seconds.",
    );
  const url = new URL(required("LIVEKIT_URL"));
  url.protocol = url.protocol === "ws:" ? "http:" : "https:";
  const rooms = new RoomServiceClient(
    url.origin,
    required("LIVEKIT_API_KEY"),
    required("LIVEKIT_API_SECRET"),
  );
  const [room] = await rooms.listRooms(["examify-" + id]);
  if (room && room.numParticipants > 0)
    throw new HttpError(409, "The voice room is still active.");
  const { data, error } = await privilegedDb()
    .from("attempts")
    .update({ ended_at: new Date().toISOString() })
    .eq("id", id)
    .eq("owner_id", owner)
    .eq("last_activity_at", lastActivity)
    .is("ended_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(409, "Session changed. Refresh its status.");
}
