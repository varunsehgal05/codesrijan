/** Convert the profile's display value (for example, "4th Year") into the
 * numeric option value used by the hackathon registration form. */
export function normalizeAcademicYear(value: unknown): string {
  const year = String(value ?? "").trim().toLowerCase();
  if (!year) return "";
  if (year === "other" || /\b5(?:th)?\s*year\b/.test(year)) return "other";

  const namedYear = year.match(/\b(first|second|third|fourth)\s+year\b/);
  if (namedYear) {
    return String({ first: 1, second: 2, third: 3, fourth: 4 }[namedYear[1] as "first" | "second" | "third" | "fourth"]);
  }

  const numericYear = year.match(/\b([1-4])(?:st|nd|rd|th)?(?:\s*year)?\b/);
  return numericYear?.[1] ?? "";
}
