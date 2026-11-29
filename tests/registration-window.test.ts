import test from "node:test";
import assert from "node:assert/strict";
import { getRegistrationWindowState, localDateTimeToIso, registrationAvailabilityLabel } from "../src/lib/registrationWindow.ts";

const instant = Date.parse("2026-11-20T12:00:00.000Z");
const baseEvent = {
  id: "event-1",
  status: "registration_open",
  registrationStart: "2026-11-20T11:00:00.000Z",
  registrationEnd: "2026-11-20T13:00:00.000Z",
};

test("registration opens at its start and closes at its exclusive end", () => {
  assert.equal(getRegistrationWindowState({ ...baseEvent, registrationStart: instant }, instant), "open");
  assert.equal(getRegistrationWindowState({ ...baseEvent, registrationEnd: instant }, instant), "closed");
});

test("ISO offsets represent the same instant across time zones", () => {
  assert.equal(
    getRegistrationWindowState({
      ...baseEvent,
      registrationStart: "2026-11-20T17:30:00+05:30",
      registrationEnd: "2026-11-20T18:30:00+05:30",
    }, instant),
    "open",
  );
});

test("registration status and configured dates must both permit enrollment", () => {
  assert.equal(getRegistrationWindowState({ ...baseEvent, status: "upcoming" }, instant), "open");
  assert.equal(getRegistrationWindowState({ ...baseEvent, status: "completed" }, instant), "status_closed");
  assert.equal(getRegistrationWindowState({ ...baseEvent, registrationEnd: "2026-11-20T11:59:59.999Z" }, instant), "closed");
  assert.equal(getRegistrationWindowState({ ...baseEvent, registrationStart: "2026-11-20T12:00:00.001Z" }, instant), "not_started");
  assert.equal(getRegistrationWindowState({ ...baseEvent, endDate: "2026-11-20T11:59:59.999Z" }, instant), "closed");
  assert.equal(getRegistrationWindowState({ ...baseEvent, lifecycleState: "completed" }, instant), "status_closed");
});

test("missing, invalid, and reversed windows are unavailable", () => {
  assert.equal(getRegistrationWindowState({ ...baseEvent, registrationStart: undefined }, instant), "invalid");
  assert.equal(getRegistrationWindowState({ ...baseEvent, registrationEnd: null }, instant), "invalid");
  assert.equal(getRegistrationWindowState({ ...baseEvent, registrationStart: "not-a-date" }, instant), "invalid");
  assert.equal(getRegistrationWindowState({
    ...baseEvent,
    registrationStart: "2026-11-20T13:00:00.000Z",
    registrationEnd: "2026-11-20T11:00:00.000Z",
  }, instant), "invalid");
});

test("legacy demo remains open by explicit compatibility rule", () => {
  assert.equal(getRegistrationWindowState({ id: "hack-demo-2", status: "completed" }, instant), "open");
  assert.equal(getRegistrationWindowState({ id: "hack-demo-2", endDate: "2026-11-20T11:59:59.999Z" }, instant), "closed");
});

test("directory labels describe registration availability", () => {
  assert.equal(registrationAvailabilityLabel("open"), "REGISTRATION OPEN");
  assert.equal(registrationAvailabilityLabel("not_started"), "REGISTRATION NOT STARTED");
  assert.equal(registrationAvailabilityLabel("invalid"), "REGISTRATION UNAVAILABLE");
});

test("datetime-local inputs are serialized as an explicit local-time instant", () => {
  const localInput = "2026-11-20T17:30";
  assert.equal(Date.parse(localDateTimeToIso(localInput)), new Date(localInput).getTime());
  assert.equal(localDateTimeToIso(""), "");
});

