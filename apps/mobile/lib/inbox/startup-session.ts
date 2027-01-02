import { currentSessionGeneration } from "../api/session";

type StartupSessionState = {
  generation: number;
  hasSession: boolean;
  returningUser: boolean;
  userId?: string;
};

let startupSession: StartupSessionState | null = null;

/** Synchronous session status for the current generation when startup already settled it. */
export function getSettledStartupSession(): StartupSessionState | null {
  return startupSession && startupSession.generation === currentSessionGeneration()
    ? startupSession
    : null;
}

export function setSettledStartupSession(next: StartupSessionState | null): void {
  startupSession = next;
}
