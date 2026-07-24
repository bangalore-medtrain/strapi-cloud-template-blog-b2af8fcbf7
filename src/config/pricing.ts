/**
 * Registration pricing — amounts come from Strapi CMS
 * (Content Manager → Registration Pricing / Workshop Option).
 *
 * Admin enters amounts in major units (₹ / $), e.g. 4000 or 1 for a ₹1 test.
 * Razorpay receives minor units (paise / cents) = major * 100.
 */

import type { Core } from "@strapi/strapi";

export type TierKey =
  | "conference"
  | "workshops"
  | "accompanying"
  | "international"
  | "international-accompanying";

export type Membership = "member" | "non-member";

const PRICING_UID = "api::registration-pricing.registration-pricing" as const;
const WORKSHOP_UID = "api::workshop-option.workshop-option" as const;

/** Defaults used only when CMS has no rows yet (bootstrap seeds these). */
export const DEFAULT_PRICING_SEED: Array<{
  tier_key: TierKey;
  title: string;
  currency: "INR" | "USD";
  member_amount?: number;
  non_member_amount?: number;
  per_workshop?: boolean;
  workshop_unit_amount?: number;
  active: boolean;
}> = [
  {
    tier_key: "conference",
    title: "Conference Registration",
    currency: "INR",
    member_amount: 4000,
    non_member_amount: 5000,
    active: true,
  },
  {
    tier_key: "workshops",
    title: "Pre-Conference Workshops",
    currency: "INR",
    per_workshop: true,
    workshop_unit_amount: 1000,
    active: true,
  },
  {
    tier_key: "accompanying",
    title: "Accompanying Person",
    currency: "INR",
    member_amount: 5000,
    non_member_amount: 5000,
    active: true,
  },
  {
    tier_key: "international",
    title: "International Delegates",
    currency: "USD",
    member_amount: 200,
    non_member_amount: 200,
    active: true,
  },
  {
    tier_key: "international-accompanying",
    title: "International Accompanying Person",
    currency: "USD",
    member_amount: 100,
    non_member_amount: 100,
    active: true,
  },
];

export const DEFAULT_WORKSHOP_NAMES = [
  "Testing in Allergies – Skin tests, Immunocap, CRD and more",
  "AIT & Biologics",
  "Pulmonary Function Tests",
  "Food and Drug Allergies",
];

export interface PricingInput {
  tier_key: TierKey;
  membership?: Membership | null;
  workshops?: string[] | null;
}

export interface PricingResult {
  amount: number;
  currency: "INR" | "USD";
  amount_label: string;
}

function toNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Major units (₹/$) → Razorpay minor units (paise/cents). */
export function toMinorUnits(major: number): number {
  return Math.round(major * 100);
}

function formatAmountLabel(amountMinor: number, currency: "INR" | "USD"): string {
  const major = amountMinor / 100;
  if (currency === "INR") {
    return `₹${major.toLocaleString("en-IN")}`;
  }
  return `$${major.toLocaleString("en-US")}`;
}

export async function seedPricingIfEmpty(strapi: Core.Strapi) {
  const existing = await strapi.documents(PRICING_UID).findMany({ limit: 1 });
  if (existing.length === 0) {
    for (const row of DEFAULT_PRICING_SEED) {
      await strapi.documents(PRICING_UID).create({ data: row });
    }
    strapi.log.info(
      `[payment][pricing.seed] seeded ${DEFAULT_PRICING_SEED.length} registration pricing rows`
    );
  }

  const workshops = await strapi.documents(WORKSHOP_UID).findMany({ limit: 1 });
  if (workshops.length === 0) {
    for (const name of DEFAULT_WORKSHOP_NAMES) {
      await strapi.documents(WORKSHOP_UID).create({
        data: { name, active: true },
      });
    }
    strapi.log.info(
      `[payment][pricing.seed] seeded ${DEFAULT_WORKSHOP_NAMES.length} workshop options`
    );
  }
}

export async function calculatePricing(
  strapi: Core.Strapi,
  input: PricingInput
): Promise<PricingResult> {
  const { tier_key, membership, workshops } = input;

  const tiers = await strapi.documents(PRICING_UID).findMany({
    filters: { tier_key, active: true },
    limit: 1,
  });

  const tier = tiers[0];
  if (!tier) {
    throw new Error(
      `No active Registration Pricing found for tier_key: ${tier_key}. Add it in Strapi Admin.`
    );
  }

  const currency = (tier.currency as "INR" | "USD") || "INR";

  if (tier.per_workshop) {
    const selected = Array.isArray(workshops) ? workshops : [];
    if (selected.length === 0) {
      throw new Error("Select at least one workshop");
    }

    const activeWorkshops = await strapi.documents(WORKSHOP_UID).findMany({
      filters: { active: true },
      limit: 100,
    });
    const allowed = new Set(
      activeWorkshops.map((w) => w.name).filter(Boolean) as string[]
    );

    const invalid = selected.filter((name) => !allowed.has(name));
    if (invalid.length > 0) {
      throw new Error(`Invalid workshop(s): ${invalid.join(", ")}`);
    }

    const unitMajor = toNumber(tier.workshop_unit_amount);
    if (unitMajor == null || unitMajor <= 0) {
      throw new Error(
        "workshop_unit_amount must be set on the workshops pricing row in Strapi"
      );
    }

    const amount = toMinorUnits(unitMajor * selected.length);
    return {
      amount,
      currency,
      amount_label: formatAmountLabel(amount, currency),
    };
  }

  if (!membership) {
    throw new Error(`membership is required for tier_key: ${tier_key}`);
  }

  const major =
    membership === "member"
      ? toNumber(tier.member_amount)
      : toNumber(tier.non_member_amount);

  if (major == null || major <= 0) {
    throw new Error(
      `${membership} amount is missing for tier_key: ${tier_key}. Set it in Strapi Admin → Registration Pricing.`
    );
  }

  const amount = toMinorUnits(major);
  return {
    amount,
    currency,
    amount_label: formatAmountLabel(amount, currency),
  };
}
