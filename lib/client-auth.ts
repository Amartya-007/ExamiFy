"use client";

import { api, jsonBody } from "@/lib/browser-api";

export const signIn = (email: string, password: string) =>
  api<{ ok: true; restricted?: true }>("/api/auth/signin", jsonBody("POST", { email, password }));
export const signUp = (name: string, email: string, password: string) =>
  api<{ ok: true; signedIn: boolean; restricted?: true }>(
    "/api/auth/signup",
    jsonBody("POST", { name, email, password }),
  );
export const signOut = () => api("/api/auth/signout", { method: "POST" });
export const sendPasswordResetEmail = (email: string) =>
  api("/api/auth/forgot", jsonBody("POST", { email }));
export const changePassword = (currentPassword: string, newPassword: string) =>
  api("/api/settings/password", jsonBody("PATCH", { currentPassword, newPassword }));
export async function signInWithGoogle() {
  const { url } = await api<{ url: string }>("/api/auth/google", jsonBody("POST", {}));
  window.location.assign(url);
}
