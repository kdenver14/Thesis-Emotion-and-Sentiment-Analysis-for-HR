import { useEffect, useState } from "react";

// Survives in-app navigation but not a reload. Only written from effects, so it's never shared on the server.
const draft = new Map<string, unknown>();

export function useDraft<T>(key: string, initial: T) {
  // The cast is safe: each key is only written by the hook call that reads it.
  const [value, setValue] = useState<T>(() =>
    draft.has(key) ? (draft.get(key) as T) : initial,
  );
  useEffect(() => {
    draft.set(key, value);
  }, [key, value]);
  return [value, setValue] as const;
}

export function clearDraft(): void {
  draft.clear();
}
