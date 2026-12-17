import type { User } from '@cinescale/contracts';
import { useMemo, useSyncExternalStore } from 'react';

export interface Session {
  token: string;
  user: User;
}

const STORAGE_KEY = 'cinescale.session';
const CHANGE_EVENT = 'cinescale:session';

// Development-grade session storage. A production app would use an httpOnly cookie instead.

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function readRaw(): string | null {
  return window.localStorage.getItem(STORAGE_KEY);
}

function noServerValue(): string | null {
  return null;
}

function subscribeNothing(): () => void {
  return () => undefined;
}

function hydrated(): boolean {
  return true;
}

function notHydrated(): boolean {
  return false;
}

function parse(raw: string | null): Session | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null && 'token' in value && 'user' in value) {
      if (typeof value.token === 'string' && typeof value.user === 'object') {
        return value as Session;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The signed-in session, kept in sync across tabs and components.
 * `ready` is false during server rendering and the first client render, so pages can wait
 * before deciding to redirect to sign-in.
 */
export function useSession(): { session: Session | null; ready: boolean } {
  const raw = useSyncExternalStore(subscribe, readRaw, noServerValue);
  const ready = useSyncExternalStore(subscribeNothing, hydrated, notHydrated);
  const session = useMemo(() => parse(raw), [raw]);
  return { session, ready };
}

/** The current session read directly, for use inside event handlers. */
export function currentSession(): Session | null {
  return parse(readRaw());
}

export function saveSession(session: Session): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function clearSession(): void {
  window.localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}
