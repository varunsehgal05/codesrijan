export type HackathonPricingInput = {
  entryType?: unknown;
  fee?: unknown;
  feeBasis?: unknown;
  currency?: unknown;
};

export type HackathonPricing =
  | { status: "free"; amount: 0 }
  | { status: "paid"; amount: number; currency: "INR"; feeBasis: "per_team" | "per_participant" }
  | { status: "unavailable"; reason: string };

const FEE_BASES = new Set(["per_team", "per_participant"]);

export function resolveHackathonPricing(event: HackathonPricingInput | null | undefined): HackathonPricing {
  if (!event || typeof event.fee !== "number" || !Number.isFinite(event.fee)) {
    return { status: "unavailable", reason: "fee_missing_or_invalid" };
  }
  if (event.fee < 0) return { status: "unavailable", reason: "fee_negative" };

  if (event.fee === 0) {
    return event.entryType === "free"
      ? { status: "free", amount: 0 }
      : { status: "unavailable", reason: "zero_fee_requires_explicit_free_type" };
  }

  if (event.entryType !== undefined && !["paid", "free"].includes(String(event.entryType))) {
    return { status: "unavailable", reason: "entry_type_invalid" };
  }
  if (event.currency !== "INR") return { status: "unavailable", reason: "currency_missing_or_unsupported" };
  if (typeof event.feeBasis !== "string" || !FEE_BASES.has(event.feeBasis)) {
    return { status: "unavailable", reason: "fee_basis_missing_or_invalid" };
  }

  // A positive configured amount must never be presented as free, even if a stale
  // entryType says "free" or is absent.
  return {
    status: "paid",
    amount: event.fee,
    currency: "INR",
    feeBasis: event.feeBasis as "per_team" | "per_participant",
  };
}

export function formatHackathonFee(amount: number, currency: "INR"): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function feeBasisLabel(feeBasis: "per_team" | "per_participant"): string {
  return feeBasis === "per_participant" ? "MEMBER" : "SQUAD";
}
