"use client";

import { Room, RoomEvent, Track, ParticipantKind } from "livekit-client";
import type { Turn } from "./interviews";

type Start = { mode: "setup" } | { mode: "practice"; interviewId: string };
type Events = {
  caption: (turn: Turn) => void;
  progress?: (current: number, total: number) => void;
  speaking?: (agentSpeaking: boolean) => void;
  disconnected?: () => void;
  audioBlocked?: () => void;
};

// Join a voice session. Call from the Join button; the caller owns the audio container.
export async function joinVoice(input: Start, audio: HTMLElement, events: Events, micId?: string) {
  const response = await fetch("/api/voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error?.message ?? "Unable to start a voice session.");
  }
  const { id, url, token } = (await response.json()) as {
    id: string;
    url: string;
    token: string;
  };
  const room = new Room({
    audioCaptureDefaults: { deviceId: micId, echoCancellation: true },
  });
  const elements = new Set<HTMLMediaElement>();
  room.on(RoomEvent.TrackSubscribed, (track) => {
    if (track.kind !== Track.Kind.Audio) return;
    const el = track.attach();
    elements.add(el);
    audio.appendChild(el);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    for (const el of track.detach()) {
      elements.delete(el);
      el.remove();
    }
  });
  room.on(RoomEvent.DataReceived, (bytes, participant, _, topic) => {
    if (participant?.kind !== ParticipantKind.AGENT) return;
    let message;
    try {
      message = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return; // a malformed packet must not break the room's other listeners
    }
    if (topic === "examify.caption") events.caption(message as Turn);
    if (
      topic === "examify.progress" &&
      typeof message.current === "number" &&
      typeof message.total === "number"
    )
      events.progress?.(message.current, message.total);
  });
  room.on(RoomEvent.ActiveSpeakersChanged, (speakers) =>
    events.speaking?.(speakers.some((p) => p.kind === ParticipantKind.AGENT)),
  );
  room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
    if (!room.canPlaybackAudio) events.audioBlocked?.();
  });
  room.on(RoomEvent.Disconnected, () => {
    for (const el of elements) el.remove();
    elements.clear();
    events.disconnected?.();
  });
  try {
    await room.connect(url, token);
    await room.localParticipant.setMicrophoneEnabled(true);
    await room.startAudio();
  } catch (error) {
    await room.disconnect(true);
    throw error;
  }
  return {
    id,
    saveScratchpad: async (scratchpad: string) => {
      const saved = await fetch(`/api/attempts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scratchpad }),
      });
      if (!saved.ok) throw new Error("Unable to save scratchpad.");
    },
    setMuted: (muted: boolean) => room.localParticipant.setMicrophoneEnabled(!muted),
    selectMicrophone: (deviceId: string) => room.switchActiveDevice("audioinput", deviceId),
    selectSpeaker: (deviceId: string) => room.switchActiveDevice("audiooutput", deviceId),
    enablePlayback: () => room.startAudio(),
    end: () => room.disconnect(true),
  };
}
