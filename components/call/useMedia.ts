"use client";

import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { useBrowserValue } from "@/lib/use-browser-value";

const canCapture = () => !!navigator.mediaDevices?.getUserMedia;

export type DeviceLists = {
  mics: MediaDeviceInfo[];
  cams: MediaDeviceInfo[];
  speakers: MediaDeviceInfo[];
};
export type Permission = "prompt" | "granted" | "denied" | "unsupported";

/** Enumerate input/output devices; labels appear once permission has been granted. */
export function useDevices(refreshKey: unknown) {
  const [devices, setDevices] = useState<DeviceLists>({ mics: [], cams: [], speakers: [] });
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const load = () =>
      navigator.mediaDevices.enumerateDevices().then((all) =>
        setDevices({
          mics: all.filter((d) => d.kind === "audioinput" && d.deviceId),
          cams: all.filter((d) => d.kind === "videoinput" && d.deviceId),
          speakers: all.filter((d) => d.kind === "audiooutput" && d.deviceId),
        }),
      );
    load();
    navigator.mediaDevices.addEventListener("devicechange", load);
    return () => navigator.mediaDevices.removeEventListener("devicechange", load);
  }, [refreshKey]);
  return devices;
}

/** Camera preview stream. Stops tracks on change and unmount. */
export function useCamera(enabled: boolean, deviceId?: string) {
  const supported = useBrowserValue(canCapture, true);
  // Results are tagged with the request they answer, so a stopped stream is never returned.
  const request = enabled && supported ? (deviceId ?? "") : null;
  const [result, setResult] = useState<{
    for: string;
    stream: MediaStream | null;
    error: Permission | null;
  } | null>(null);
  useEffect(() => {
    if (request === null) return;
    let active = true;
    let s: MediaStream | null = null;
    navigator.mediaDevices
      .getUserMedia({
        video: request ? { deviceId: { exact: request } } : { width: 1280, height: 720 },
        audio: false,
      })
      .then((st) => {
        if (!active) return st.getTracks().forEach((t) => t.stop());
        s = st;
        setResult({ for: request, stream: st, error: null });
      })
      .catch(
        (e: DOMException) =>
          active &&
          setResult({
            for: request,
            stream: null,
            error: e?.name === "NotAllowedError" ? "denied" : "unsupported",
          }),
      );
    return () => {
      active = false;
      s?.getTracks().forEach((t) => t.stop());
    };
  }, [request]);
  const current = result && result.for === request ? result : null;
  return {
    stream: current?.stream ?? null,
    error: enabled && !supported ? ("unsupported" as const) : (current?.error ?? null),
  };
}
/** Microphone level meter (0-1) for the green room. Writes through a callback, not state. */
export function useMicLevel(
  enabled: boolean,
  deviceId: string | undefined,
  onLevel: (v: number) => void,
) {
  const supported = useBrowserValue(canCapture, true);
  const [permission, setPermission] = useState<Permission>("prompt");
  const emit = useEffectEvent(onLevel);
  useEffect(() => {
    if (!enabled || !supported) {
      emit(0);
      return;
    }
    let raf = 0;
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let alive = true;
    navigator.mediaDevices
      .getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true })
      .then((st) => {
        if (!alive) return st.getTracks().forEach((t) => t.stop());
        stream = st;
        setPermission("granted");
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(st).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const v of data) sum += ((v - 128) / 128) ** 2;
          emit(Math.min(1, Math.sqrt(sum / data.length) * 4));
          raf = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch(
        (e: DOMException) =>
          alive && setPermission(e?.name === "NotAllowedError" ? "denied" : "unsupported"),
      );
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      ctx?.close().catch(() => {});
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [enabled, deviceId, supported]);
  return enabled && !supported ? "unsupported" : permission;
}

/** Elapsed mm:ss timer that runs while `running`. */
export function useTimer(running: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  const fmt = useCallback(
    (s: number) =>
      `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`,
    [],
  );
  return { seconds, label: fmt(seconds) };
}

/** Plays a short two-note chime through the chosen speaker. */
export async function playTestSound(speakerId?: string) {
  const audio = new Audio();
  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  const gain = ctx.createGain();
  gain.gain.value = 0.15;
  gain.connect(dest);
  [660, 880].forEach((f, i) => {
    const o = ctx.createOscillator();
    o.frequency.value = f;
    o.connect(gain);
    o.start(ctx.currentTime + i * 0.18);
    o.stop(ctx.currentTime + i * 0.18 + 0.16);
  });
  audio.srcObject = dest.stream;
  const a = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
  if (speakerId && a.setSinkId) await a.setSinkId(speakerId).catch(() => {});
  await audio.play().catch(() => {});
  setTimeout(() => ctx.close().catch(() => {}), 700);
}
