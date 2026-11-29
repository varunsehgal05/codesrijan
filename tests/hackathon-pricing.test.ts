import test from "node:test";
import assert from "node:assert/strict";
import { feeBasisLabel, formatHackathonFee, resolveHackathonPricing } from "../src/lib/hackathonPricing.ts";

test("a paid INR event preserves amount, currency, and fee basis", () => {
  const price = resolveHackathonPricing({ entryType: "paid", fee: 100, feeBasis: "per_participant", currency: "INR" });
  assert.deepEqual(price, { status: "paid", amount: 100, currency: "INR", feeBasis: "per_participant" });
  assert.equal(formatHackathonFee(100, "INR"), "₹100");
  assert.equal(feeBasisLabel("per_participant"), "MEMBER");
});

test("a positive fee cannot be mislabeled free by stale or missing entry type", () => {
  for (const entryType of ["free", undefined]) {
    assert.equal(resolveHackathonPricing({ entryType, fee: 100, feeBasis: "per_team", currency: "INR" }).status, "paid");
  }
});

test("a configured zero fee is free only with an explicit free classification", () => {
  assert.deepEqual(resolveHackathonPricing({ entryType: "free", fee: 0 }), { status: "free", amount: 0 });
  assert.equal(resolveHackathonPricing({ entryType: "paid", fee: 0, feeBasis: "per_team", currency: "INR" }).status, "unavailable");
  assert.equal(resolveHackathonPricing({ fee: 0 }).status, "unavailable");
});

test("missing, null, malformed, and negative fee data is unavailable", () => {
  for (const fee of [undefined, null, "100", Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    assert.equal(resolveHackathonPricing({ entryType: "paid", fee, feeBasis: "per_team", currency: "INR" }).status, "unavailable");
  }
});

test("paid price requires supported currency and valid fee basis", () => {
  const base = { entryType: "paid", fee: 100, feeBasis: "per_team", currency: "INR" };
  assert.equal(resolveHackathonPricing({ ...base, currency: undefined }).status, "unavailable");
  assert.equal(resolveHackathonPricing({ ...base, currency: "USD" }).status, "unavailable");
  assert.equal(resolveHackathonPricing({ ...base, feeBasis: undefined }).status, "unavailable");
  assert.equal(resolveHackathonPricing({ ...base, feeBasis: "per_event" }).status, "unavailable");
});
