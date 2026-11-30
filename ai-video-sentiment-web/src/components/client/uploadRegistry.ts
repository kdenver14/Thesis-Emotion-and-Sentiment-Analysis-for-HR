// Lets the session page's Cancel stop an upload that's still sending.
const active = new Map<string, AbortController>();

export function trackUpload(sessionId: string, controller: AbortController): void {
  active.set(sessionId, controller);
}

export function untrackUpload(sessionId: string): void {
  active.delete(sessionId);
}

export function abortUpload(sessionId: string): void {
  active.get(sessionId)?.abort();
  active.delete(sessionId);
}
