"use client";

export type Prefs = {
  micId?: string;
  camId?: string;
  speakerId?: string;
  captions: boolean;
  joinWithCamera: boolean;
};
const KEY = "examify:prefs";
const DEFAULTS: Prefs = { captions: true, joinWithCamera: true };

export function readPrefs(): Prefs {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return DEFAULTS;
  }
}
export function writePrefs(patch: Partial<Prefs>) {
  const next = { ...readPrefs(), ...patch };
  try {
    // Hardware choices are specific to this device. Captions are stored in Supabase.
    const devicePrefs = {
      micId: next.micId,
      camId: next.camId,
      speakerId: next.speakerId,
      joinWithCamera: next.joinWithCamera,
    };
    localStorage.setItem(KEY, JSON.stringify(devicePrefs));
  } catch {}
  return next;
}
