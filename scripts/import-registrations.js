"use strict";

/**
 * Import registrations from a CSV into Strapi.
 *
 * Prerequisites:
 *  1. Strapi is running (`npm run dev`)
 *  2. Create an API token in Admin → Settings → API Tokens
 *     (Token type: Full access)
 *
 * Usage:
 *   node scripts/import-registrations.js --file path/to/registrations.csv --token YOUR_TOKEN
 *   node scripts/import-registrations.js --file path/to/registrations.csv --token YOUR_TOKEN --dry-run
 *   node scripts/import-registrations.js --file path/to/registrations.csv --token YOUR_TOKEN --amount-in-rupees
 *   node scripts/import-registrations.js --print-template
 */

const fs = require("fs");
const path = require("path");
const { parse } = require("csv-parse/sync");

const UID_PATH = "/api/registrations";
const VALID_TIER_KEYS = [
  "conference",
  "workshops",
  "accompanying",
  "international",
  "international-accompanying",
];
const VALID_MEMBERSHIPS = ["member", "non-member"];
const VALID_DESIGNATIONS = ["Member", "Non-Member", "Workshop Delegate"];
const VALID_PAYMENT_STATUSES = ["pending", "paid", "failed", "cancelled"];

const TEMPLATE = `name,email,phone,institution,city,state,iap_number,medical_council_number,designation,tier_key,membership,workshops,amount,amount_label,currency,payment_status,dob
Dr Example,example@email.com,9876543210,AIIMS,Delhi,Delhi,IAP123,MCN123,Member,conference,member,,4000,"₹4,000",INR,paid,1950-01-15
`;

function parseArgs(argv) {
  const args = {
    file: "",
    token: process.env.STRAPI_IMPORT_TOKEN || "",
    url: process.env.STRAPI_URL || "http://localhost:1337",
    dryRun: false,
    amountInRupees: false,
    printTemplate: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--file" && next) {
      args.file = next;
      i += 1;
    } else if (arg === "--token" && next) {
      args.token = next;
      i += 1;
    } else if (arg === "--url" && next) {
      args.url = next.replace(/\/$/, "");
      i += 1;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--amount-in-rupees") {
      args.amountInRupees = true;
    } else if (arg === "--print-template") {
      args.printTemplate = true;
    }
  }

  return args;
}

function normalizeKey(value) {
  return String(value || "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function pick(row, aliases) {
  for (const alias of aliases) {
    if (row[alias] != null && String(row[alias]).trim() !== "") {
      return String(row[alias]).trim();
    }
  }
  return "";
}

function mapRowKeys(row) {
  const mapped = {};
  for (const [key, value] of Object.entries(row)) {
    mapped[normalizeKey(key)] = value;
  }
  return mapped;
}

function mapTierKey(value) {
  const raw = normalizeKey(value);
  const aliases = {
    conference: "conference",
    conference_registration: "conference",
    workshops: "workshops",
    workshop: "workshops",
    pre_conference_workshops: "workshops",
    accompanying: "accompanying",
    accompanying_person: "accompanying",
    international: "international",
    international_registration: "international",
    international_accompanying: "international-accompanying",
    international_accompanying_person: "international-accompanying",
  };
  return aliases[raw] || value.trim();
}

function mapMembership(value) {
  const raw = normalizeKey(value);
  if (!raw) return "";
  if (["member", "iap_member", "iap"].includes(raw)) return "member";
  if (["non_member", "nonmember", "non_iap"].includes(raw)) return "non-member";
  return value.trim();
}

function mapDesignation(value) {
  const raw = normalizeKey(value);
  if (!raw) return "";
  if (raw === "member") return "Member";
  if (["non_member", "nonmember"].includes(raw)) return "Non-Member";
  if (["workshop_delegate", "workshop", "workshops"].includes(raw)) {
    return "Workshop Delegate";
  }
  return value.trim();
}

function mapPaymentStatus(value) {
  const raw = normalizeKey(value);
  if (!raw) return "paid";
  if (["paid", "success", "successful", "completed", "free"].includes(raw)) {
    return "paid";
  }
  if (["pending", "unpaid"].includes(raw)) return "pending";
  if (["failed", "failure"].includes(raw)) return "failed";
  if (["cancelled", "canceled"].includes(raw)) return "cancelled";
  return value.trim();
}

function parseWorkshops(value) {
  if (!value) return [];
  const trimmed = value.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      // fall through to comma split
    }
  }
  return trimmed
    .split(/[,;|]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseDob(value) {
  if (!value) return undefined;
  const trimmed = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) return trimmed;

  const dmy = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(trimmed);
  if (dmy) {
    const day = dmy[1].padStart(2, "0");
    const month = dmy[2].padStart(2, "0");
    const year = dmy[3];
    return `${year}-${month}-${day}`;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const year = parsed.getFullYear();
    const month = String(parsed.getMonth() + 1).padStart(2, "0");
    const day = String(parsed.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  throw new Error(`Invalid dob: ${value}`);
}

function parseAmount(value, amountInRupees) {
  if (!value) return 0;
  const cleaned = value.replace(/[₹$,\s]/g, "");
  const number = Number(cleaned);
  if (Number.isNaN(number)) {
    throw new Error(`Invalid amount: ${value}`);
  }
  if (amountInRupees) {
    return Math.round(number * 100);
  }
  return Math.round(number);
}

function toRegistration(row, options) {
  const name = pick(row, ["name", "full_name", "delegate_name", "participant_name"]);
  const email = pick(row, ["email", "email_id", "e_mail"]);
  const phone = pick(row, ["phone", "mobile", "contact", "phone_number", "mobile_number"]);
  const tier_key = mapTierKey(
    pick(row, ["tier_key", "tier", "registration_type", "category"])
  );
  const membership = mapMembership(
    pick(row, ["membership", "member_type", "iap_membership"])
  );
  const designation = mapDesignation(
    pick(row, ["designation", "delegate_type"])
  );
  const payment_status = mapPaymentStatus(
    pick(row, ["payment_status", "status", "payment"])
  );

  if (!name) throw new Error("name is required");
  if (!email) throw new Error("email is required");
  if (!phone) throw new Error("phone is required");
  if (!tier_key) throw new Error("tier_key is required");
  if (!VALID_TIER_KEYS.includes(tier_key)) {
    throw new Error(`Invalid tier_key: ${tier_key}`);
  }
  if (membership && !VALID_MEMBERSHIPS.includes(membership)) {
    throw new Error(`Invalid membership: ${membership}`);
  }
  if (designation && !VALID_DESIGNATIONS.includes(designation)) {
    throw new Error(`Invalid designation: ${designation}`);
  }
  if (!VALID_PAYMENT_STATUSES.includes(payment_status)) {
    throw new Error(`Invalid payment_status: ${payment_status}`);
  }

  const workshops = parseWorkshops(pick(row, ["workshops", "workshop"]));
  const amount = parseAmount(
    pick(row, ["amount", "paid_amount", "fee"]),
    options.amountInRupees
  );
  const dob = parseDob(pick(row, ["dob", "date_of_birth", "birth_date"]));

  const data = {
    name,
    email,
    phone: phone.replace(/\.0$/, ""),
    institution: pick(row, ["institution", "organization", "organisation", "hospital"]) || undefined,
    city: pick(row, ["city"]) || undefined,
    state: pick(row, ["state"]) || undefined,
    iap_number: pick(row, ["iap_number", "iap", "iap_no"]) || undefined,
    medical_council_number:
      pick(row, ["medical_council_number", "mci_number", "mcn"]) || undefined,
    designation: designation || undefined,
    tier_key,
    membership: membership || undefined,
    workshops,
    amount,
    amount_label: pick(row, ["amount_label", "amount_display"]) || undefined,
    currency: pick(row, ["currency"]) || "INR",
    payment_status,
    dob,
    razorpay_order_id: pick(row, ["razorpay_order_id", "order_id"]) || undefined,
    razorpay_payment_id: pick(row, ["razorpay_payment_id", "payment_id"]) || undefined,
  };

  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined && value !== "")
  );
}

async function createRegistration(baseUrl, token, data) {
  const res = await fetch(`${baseUrl}${UID_PATH}?status=published`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ data }),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      body?.error?.message ||
      body?.message ||
      JSON.stringify(body) ||
      `HTTP ${res.status}`;
    throw new Error(message);
  }
  return body;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.printTemplate) {
    process.stdout.write(TEMPLATE);
    return;
  }

  if (!args.file) {
    console.error("Missing --file path/to/registrations.csv");
    console.error("Run with --print-template to see the expected CSV headers.");
    process.exit(1);
  }

  const filePath = path.resolve(args.file);
  if (!fs.existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  if (!args.dryRun && !args.token) {
    console.error("Missing API token. Pass --token YOUR_TOKEN");
    console.error("Create one in Strapi Admin → Settings → API Tokens (Full access).");
    process.exit(1);
  }

  const csv = fs.readFileSync(filePath, "utf8");
  const rows = parse(csv, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
    bom: true,
  }).map(mapRowKeys);

  console.log(`Read ${rows.length} row(s) from ${filePath}`);
  if (args.dryRun) {
    console.log("Dry run — nothing will be written to Strapi.\n");
  }

  let ok = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const line = i + 2;
    try {
      const data = toRegistration(rows[i], {
        amountInRupees: args.amountInRupees,
      });

      if (args.dryRun) {
        console.log(`OK  line ${line}  ${data.email}  ${data.tier_key}  ${data.payment_status}`);
        ok += 1;
        continue;
      }

      await createRegistration(args.url, args.token, data);
      console.log(`OK  line ${line}  ${data.email}`);
      ok += 1;
    } catch (error) {
      failed += 1;
      console.error(`FAIL line ${line}  ${error.message}`);
    }
  }

  console.log(`\nDone. imported=${ok} failed=${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
