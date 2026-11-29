import { test, expect } from "@playwright/test";
import { normalizeAcademicYear } from "../src/lib/academicYear";

test.describe("registration profile year normalization", () => {
  test("maps profile labels and numeric values to registration options", () => {
    expect(normalizeAcademicYear("4th Year")).toBe("4");
    expect(normalizeAcademicYear("Third Year")).toBe("3");
    expect(normalizeAcademicYear("2")).toBe("2");
    expect(normalizeAcademicYear("Year 1")).toBe("1");
    expect(normalizeAcademicYear("5th Year / Dual")).toBe("other");
    expect(normalizeAcademicYear("Other")).toBe("other");
    expect(normalizeAcademicYear("")).toBe("");
  });
});
