import type { Role } from "~/types/roles";

export const TREND_WINDOWS: Record<Role, readonly number[]> = {
  MANAGER: [30],
  DIRECTOR: [30, 90],
  STAFF: [],
} as const;

export const WINDOW_LABELS: Record<number, string> = {
  30: "Last 30 days",
  90: "Last 3 months",
};

export function allowedWindows(role: Role): readonly number[] {
  return TREND_WINDOWS[role];
}

export function hasTrendAccess(role: Role): boolean {
  return TREND_WINDOWS[role].length > 0;
}

// Anything not allowed falls back to the role's smallest window. null means no trend access.
export function resolveTrendDays(
  role: Role,
  requested: unknown,
): number | null {
  const windows = TREND_WINDOWS[role];
  if (windows.length === 0) return null;

  const min = windows[0]!;
  const n = Number(requested);
  if (!Number.isFinite(n)) return min;
  return windows.includes(n) ? n : min;
}
