"use client";

import { joinVoice } from "./voice-client";

type Room = Awaited<ReturnType<typeof joinVoice>>;
type Events = {
  "call-start": [];
  "call-end": [];
  "speech-start": [];
  "speech-end": [];
  "volume-level": [number];
  message: [Message];
  error: [unknown];
};

const events = new EventTarget();
// Per listener and event name, so one function can listen to several events.
const subscriptions = new WeakMap<object, Map<string, EventListener>>();

function emit<K extends keyof Events>(name: K, ...args: Events[K]) {
  events.dispatchEvent(new CustomEvent(name, { detail: args }));
}

let room: Room | undefined;
let starting: Promise<void> | undefined;
let cancelled = false;
let micId: string | undefined;
let speakerId: string | undefined;
let attemptId: string | undefined;

async function connect() {
  const id = location.pathname.split("/").filter(Boolean).at(-1);
  const setup = id === "voice";
  if (!setup && !id) throw Error("Interview ID is missing");
  cancelled = false;
  attemptId = undefined;
  const audio = document.createElement("div");
  audio.hidden = true;
  document.body.appendChild(audio);
  let joined: Room | undefined;
  let connected = false;
  try {
    joined = await joinVoice(
      setup ? { mode: "setup" } : { mode: "practice", interviewId: id! },
      audio,
      {
        caption: (turn) =>
          emit("message", {
            type: "transcript",
            transcriptType: "final",
            role: turn.role,
            transcript: turn.content,
          } as TranscriptMessage),
        speaking: (speaking) => emit(speaking ? "speech-start" : "speech-end"),
        disconnected: () => {
          audio.remove();
          if (room === joined) room = undefined;
          if (connected) emit("call-end");
        },
      },
      micId,
    );
    attemptId = joined.id;
    // stop() ran while connecting (the user ended the call or left the page): hang up at once.
    if (cancelled) {
      await joined.end().catch(() => {});
      audio.remove();
      emit("call-end");
      return;
    }
    room = joined;
    connected = true;
    if (speakerId) await joined.selectSpeaker(speakerId);
    emit("call-start");
  } catch (error) {
    audio.remove();
    emit("error", error);
    throw error;
  }
}

export const voiceRoom = {
  on<K extends keyof Events>(name: K, listener: (...args: Events[K]) => void) {
    const fn = (event: Event) => listener(...(event as CustomEvent<Events[K]>).detail);
    const byName = subscriptions.get(listener) ?? new Map<string, EventListener>();
    const previous = byName.get(name);
    if (previous) events.removeEventListener(name, previous);
    byName.set(name, fn);
    subscriptions.set(listener, byName);
    events.addEventListener(name, fn);
  },
  off<K extends keyof Events>(name: K, listener: (...args: Events[K]) => void) {
    const byName = subscriptions.get(listener);
    const callback = byName?.get(name);
    if (callback) events.removeEventListener(name, callback);
    byName?.delete(name);
  },
  get attemptId() {
    return attemptId;
  },
  /** Joins the call. Repeated calls while connecting or connected share the one session. */
  start() {
    if (room) return Promise.resolve();
    starting ??= connect().finally(() => {
      starting = undefined;
    });
    return starting;
  },
  stop() {
    if (starting) cancelled = true;
    void room?.end().catch((error) => emit("error", error));
  },
  setMuted(muted: boolean) {
    void room?.setMuted(muted).catch((error) => emit("error", error));
  },
  setInputDevicesAsync({ audioDeviceId }: { audioDeviceId: string }) {
    micId = audioDeviceId;
    void room?.selectMicrophone(audioDeviceId).catch((error) => emit("error", error));
  },
  setOutputDeviceAsync({ outputDeviceId }: { outputDeviceId: string }) {
    speakerId = outputDeviceId;
    void room?.selectSpeaker(outputDeviceId).catch((error) => emit("error", error));
  },
};
