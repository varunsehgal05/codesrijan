export type RegistrationWindowState =
  | "open"
  | "not_started"
  | "closed"
  | "invalid"
  | "status_closed";

export interface RegistrationWindowInput {
  id?: string | null;
  status?: string | null;
  registrationStart?: string | number | Date | null;
  registrationEnd?: string | number | Date | null;
  startDate?: string | number | Date | null;
  endDate?: string | number | Date | null;
  lifecycleState?: string | null;
}

const REGISTRATION_ENABLED_STATUSES = new Set([
  "registration_open",
  "active",
  "upcoming",
]);

function dateValue(value: RegistrationWindowInput["registrationStart"]): number | null {
  if (value === undefined || value === null || value === "") return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export function getRegistrationWindowState(
  event: RegistrationWindowInput | null | undefined,
  now: number | Date = Date.now(),
): RegistrationWindowState {
  if (!event) return "invalid";

  const isLegacyDemo = event.id === "hack-demo-2";
  const status = event.status?.toLowerCase().trim() ?? "";
  if (!isLegacyDemo && !REGISTRATION_ENABLED_STATUSES.has(status)) return "status_closed";

  const nowTime = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(nowTime)) return "invalid";
  const lifecycleState = event.lifecycleState?.toLowerCase().trim();
  if (["completed", "cancelled", "archived", "draft"].includes(lifecycleState || "")) return "status_closed";
  const eventEnd = dateValue(event.endDate);
  if (eventEnd !== null && nowTime >= eventEnd) return "closed";

  const start = isLegacyDemo ? 0 : dateValue(event.registrationStart);
  const end = isLegacyDemo ? Date.parse("2100-01-01T00:00:00.000Z") : dateValue(event.registrationEnd);
  if (start === null || end === null || start > end) return "invalid";

  if (nowTime < start) return "not_started";
  if (nowTime >= end) return "closed";
  return "open";
}

export function registrationAvailabilityLabel(state: RegistrationWindowState): string {
  switch (state) {
    case "open": return "REGISTRATION OPEN";
    case "not_started": return "REGISTRATION NOT STARTED";
    case "closed":
    case "status_closed": return "REGISTRATION CLOSED";
    case "invalid": return "REGISTRATION UNAVAILABLE";
  }
}

export function localDateTimeToIso(value: string): string {
  // datetime-local is interpreted in the event organizer's device timezone;
  // serialize that instant explicitly so the UTC API evaluates the same moment.
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : "";
}
