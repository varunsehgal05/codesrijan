import test from "node:test";
import assert from "node:assert/strict";
import { areProblemStatementsReleased } from "../src/lib/problemRelease.ts";

const before = new Date("2026-11-25T12:00:00.000Z");
const after = new Date("2026-11-25T12:00:00.001Z");
const startDate = "2026-11-25T12:00:00.000Z";

test("manual release stays locked before and after the scheduled start until explicitly revealed", () => {
  const manual = { status: "active", problemRevealMode: "manual", problemStatementsRevealed: false, startDate };
  assert.equal(areProblemStatementsReleased(manual, before), false);
  assert.equal(areProblemStatementsReleased(manual, after), false);
  assert.equal(areProblemStatementsReleased({ ...manual, problemStatementsRevealed: true }, after), true);
});

test("immediate and at-start modes follow their configured release policy", () => {
  assert.equal(areProblemStatementsReleased({ status: "active", problemRevealMode: "immediate" }, before), true);
  assert.equal(areProblemStatementsReleased({ status: "active", problemRevealMode: "at_start", startDate }, before), true);
  assert.equal(areProblemStatementsReleased({ status: "active", problemRevealMode: "at_start", startDate }, new Date(new Date(startDate).getTime() - 1)), false);
  assert.equal(areProblemStatementsReleased({ status: "active", problemRevealMode: "at_start", startDate: "invalid" }, after), false);
});

test("missing and unknown release configuration fails closed", () => {
  assert.equal(areProblemStatementsReleased(undefined, after), false);
  assert.equal(areProblemStatementsReleased({ status: "active", startDate }, after), false);
  assert.equal(areProblemStatementsReleased({ status: "active", problemRevealMode: "manual", startDate }, after), false);
});

test("event lifecycle blocks drafts, cancelled and archived events even when reveal flags are set", () => {
  for (const status of ["draft", "cancelled", "canceled", "archived"]) {
    assert.equal(areProblemStatementsReleased({ status, problemRevealMode: "immediate", problemStatementsRevealed: true }, after), false);
  }
  assert.equal(areProblemStatementsReleased({ status: "active", isArchived: true, problemRevealMode: "immediate" }, after), false);
  assert.equal(areProblemStatementsReleased({ status: "mystery", problemRevealMode: "immediate" }, after), false);
});
