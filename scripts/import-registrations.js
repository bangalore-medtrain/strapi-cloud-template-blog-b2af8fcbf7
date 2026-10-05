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
    files: [],
    token: process.env.STRAPI_IMPORT_TOKEN || "",
    url: process.env.STRAPI_URL || "http://localhost:1337",
    dryRun: false,
    amountInRupees: false,
    printTemplate: false,
    deleteAll: false,
    dedupe: false,
    skipExisting: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if ((arg === "--file" || arg === "--files") && next) {
      args.files.push(next);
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
    } else if (arg === "--delete-all") {
      args.deleteAll = true;
    } else if (arg === "--dedupe") {
      args.dedupe = true;
    } else if (arg === "--skip-existing") {
      args.skipExisting = true;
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
  if (!raw) return "";

  if (raw.includes("international") && raw.includes("accompanying")) {
    return "international-accompanying";
  }
  if (raw.includes("accompanying")) return "accompanying";
  if (raw.includes("international")) return "international";
  // "Pre Conference Workshop + Conference" — keep as conference
  if (
    raw === "pre_conference_workshop_conference" ||
    raw.endsWith("workshop_conference")
  ) {
    return "conference";
  }
  if (raw.includes("workshop")) return "workshops";
  if (raw.includes("conference")) return "conference";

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
  let items = [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        items = parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      items = [];
    }
  }
  if (items.length === 0) {
    items = trimmed
      .split(/[,;|]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return items.filter((item) => {
    const n = normalizeKey(item);
    if (!n) return false;
    if (VALID_TIER_KEYS.includes(n)) return false;
    if (
      [
        "conference_registration",
        "pre_conference_workshop_conference",
        "international_accompanying_person",
      ].includes(n)
    ) {
      return false;
    }
    return true;
  });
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

function parseNumber(value) {
  if (!value) return null;
  const cleaned = String(value).replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const number = Number(cleaned);
  return Number.isNaN(number) ? null : number;
}

function parseAmount(rawAmount, amountLabel, amountInRupees) {
  const fromLabel = parseNumber(amountLabel);
  if (fromLabel != null && fromLabel > 0) {
    return Math.round(fromLabel * 100);
  }

  const number = parseNumber(rawAmount);
  if (number == null) return 0;
  if (amountInRupees || number < 10000) {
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
    pick(row, ["amount_label", "amount_display"]),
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
      pick(row, [
        "medical_council_number",
        "medical_council_no",
        "mci_number",
        "mcn",
      ]) || undefined,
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

function scoreRegistration(data, sourceIndex) {
  const statusScore = {
    paid: 4,
    pending: 2,
    failed: 1,
    cancelled: 0,
  }[data.payment_status] || 0;
  const completeness =
    (data.razorpay_payment_id ? 2 : 0) +
    (data.razorpay_order_id ? 1 : 0) +
    (data.dob ? 1 : 0);
  return statusScore * 100 + completeness * 10 + sourceIndex;
}

function dedupeRegistrations(items) {
  const byPayment = new Map();
  for (const item of items) {
    const paymentId = item.data.razorpay_payment_id;
    if (!paymentId) continue;
    const existing = byPayment.get(paymentId);
    if (!existing || item.score > existing.score) {
      byPayment.set(paymentId, item);
    }
  }

  const byEmailTier = new Map();
  for (const item of items) {
    const paymentId = item.data.razorpay_payment_id;
    if (paymentId && byPayment.get(paymentId) !== item) continue;

    const key = `${String(item.data.email).toLowerCase()}|${item.data.tier_key}`;
    const existing = byEmailTier.get(key);
    if (!existing || item.score > existing.score) {
      byEmailTier.set(key, item);
    }
  }

  return [...byEmailTier.values()].sort((a, b) => a.sourceIndex - b.sourceIndex);
}

async function authHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

async function listRegistrations(baseUrl, token, status) {
  const entries = [];
  let page = 1;
  while (true) {
    const url = new URL(`${baseUrl}${UID_PATH}`);
    url.searchParams.set("pagination[page]", String(page));
    url.searchParams.set("pagination[pageSize]", "100");
    if (status) url.searchParams.set("status", status);

    const res = await fetch(url, { headers: await authHeaders(token) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        body?.error?.message || body?.message || `Failed to list registrations (${res.status})`
      );
    }

    const data = Array.isArray(body.data) ? body.data : [];
    entries.push(...data);

    const pageCount = body.meta?.pagination?.pageCount || 1;
    if (page >= pageCount) break;
    page += 1;
  }
  return entries;
}

async function listAllRegistrations(baseUrl, token) {
  const published = await listRegistrations(baseUrl, token, "published");
  let drafts = [];
  try {
    drafts = await listRegistrations(baseUrl, token, "draft");
  } catch {
    drafts = [];
  }

  const seen = new Set();
  return [...published, ...drafts].filter((entry) => {
    const id = entry.documentId || entry.id;
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function registrationKeys(data) {
  if (data.razorpay_payment_id) return [`pay:${data.razorpay_payment_id}`];
  if (data.razorpay_order_id) return [`order:${data.razorpay_order_id}`];
  return [`email:${String(data.email || "").toLowerCase()}|${data.tier_key}`];
}

function buildExistingKeySet(entries) {
  const keys = new Set();
  for (const entry of entries) {
    if (entry.razorpay_payment_id) keys.add(`pay:${entry.razorpay_payment_id}`);
    if (entry.razorpay_order_id) keys.add(`order:${entry.razorpay_order_id}`);
    keys.add(`email:${String(entry.email || "").toLowerCase()}|${entry.tier_key}`);
  }
  return keys;
}

async function deleteAllRegistrations(baseUrl, token) {
  const all = await listAllRegistrations(baseUrl, token);

  console.log(`Deleting ${all.length} existing registration(s)...`);
  let deleted = 0;
  for (const entry of all) {
    const id = entry.documentId || entry.id;
    const res = await fetch(`${baseUrl}${UID_PATH}/${id}`, {
      method: "DELETE",
      headers: await authHeaders(token),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(
        body?.error?.message || body?.message || `Failed to delete ${id} (${res.status})`
      );
    }
    deleted += 1;
    if (deleted % 25 === 0) {
      console.log(`Deleted ${deleted}/${all.length}`);
    }
  }
  console.log(`Deleted ${deleted} registration(s).\n`);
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

  if (args.files.length === 0) {
    console.error("Missing --file path/to/registrations.csv");
    console.error("Run with --print-template to see the expected CSV headers.");
    process.exit(1);
  }

  if (!args.dryRun && !args.token) {
    console.error("Missing API token. Pass --token YOUR_TOKEN");
    console.error("Create one in Strapi Admin → Settings → API Tokens (Full access).");
    process.exit(1);
  }

  if (args.deleteAll) {
    if (args.dryRun) {
      console.log("Dry run — would delete all existing registrations first.\n");
    } else {
      await deleteAllRegistrations(args.url, args.token);
    }
  }

  const mapped = [];
  for (let sourceIndex = 0; sourceIndex < args.files.length; sourceIndex += 1) {
    const filePath = path.resolve(args.files[sourceIndex]);
    if (!fs.existsSync(filePath)) {
      console.error(`File not found: ${filePath}`);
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

    for (let i = 0; i < rows.length; i += 1) {
      const line = i + 2;
      try {
        const data = toRegistration(rows[i], {
          amountInRupees: args.amountInRupees,
        });
        mapped.push({
          data,
          sourceIndex,
          file: path.basename(filePath),
          line,
          score: scoreRegistration(data, sourceIndex),
        });
      } catch (error) {
        console.error(`FAIL ${path.basename(filePath)} line ${line}  ${error.message}`);
        process.exitCode = 1;
      }
    }
  }

  let items = args.dedupe ? dedupeRegistrations(mapped) : mapped;
  if (args.dedupe) {
    console.log(
      `Deduped ${mapped.length} mapped row(s) down to ${items.length} unique email+tier registration(s).`
    );
  }

  if (args.skipExisting) {
    if (!args.token) {
      console.error("--skip-existing needs --token to read existing registrations.");
      process.exit(1);
    }
    const existing = await listAllRegistrations(args.url, args.token);
    const existingKeys = buildExistingKeySet(existing);
    const before = items.length;
    items = items.filter((item) => {
      const found = registrationKeys(item.data).some((key) => existingKeys.has(key));
      if (found) {
        console.log(`SKIP ${item.file}:${item.line}  ${item.data.email}  already exists`);
      }
      return !found;
    });
    console.log(
      `Found ${existing.length} existing registration(s); skipping ${before - items.length}, ${items.length} new.\n`
    );
  }

  if (args.dryRun) {
    console.log("Dry run — nothing will be written to Strapi.\n");
  }

  let ok = 0;
  let failed = 0;

  for (const item of items) {
    try {
      if (args.dryRun) {
        console.log(
          `OK  ${item.file}:${item.line}  ${item.data.email}  ${item.data.tier_key}  ${item.data.payment_status}`
        );
        ok += 1;
        continue;
      }

      await createRegistration(args.url, args.token, item.data);
      console.log(`OK  ${item.data.email}  ${item.data.tier_key}  ${item.data.payment_status}`);
      ok += 1;
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${item.file}:${item.line}  ${error.message}`);
    }
  }

  console.log(`\nDone. imported=${ok} failed=${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
