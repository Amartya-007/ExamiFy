"use client";
import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

/** A value only the browser knows (locale, media support). `server` is used for SSR and hydration. */
export const useBrowserValue = <T>(read: () => T, server: T) =>
  useSyncExternalStore(noSubscription, read, () => server);
