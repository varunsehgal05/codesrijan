export interface ProblemReleaseEvent {
  status?: unknown;
  isArchived?: unknown;
  problemStatementsRevealed?: unknown;
  problemRevealMode?: unknown;
  startDate?: unknown;
}

/** Resolve the event's explicit release policy without treating manual as at-start. */
export function areProblemStatementsReleased(
  event: ProblemReleaseEvent | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!event) return false;
  const status = typeof event.status === "string" ? event.status.toLowerCase().trim() : "";
  if (event.isArchived === true || ["draft", "cancelled", "canceled", "archived"].includes(status)) return false;
  if (!["registration_open", "registration_closed", "active", "upcoming", "submission_open", "evaluation", "completed"].includes(status)) return false;
  if (event.problemRevealMode === "manual") return event.problemStatementsRevealed === true;
  if (event.problemRevealMode === "immediate") return true;
  if (event.problemRevealMode !== "at_start" || event.startDate == null) return false;

  const start = event.startDate instanceof Date
    ? event.startDate
    : new Date(event.startDate as string | number);
  return Number.isFinite(start.getTime()) && now.getTime() >= start.getTime();
}
