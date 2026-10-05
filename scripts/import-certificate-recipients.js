"use strict";

/**
 * Import certificate recipients (name, email, phone, category) from Excel (.xlsx) or CSV into
 * Strapi and link each person to one or more Certificate Templates. Nothing is deleted.
 *
 * Which certificate a row gets:
 *  - --certificate <key>  every row in the file gets that template (e.g. workshop-1)
 *  - otherwise the Category column decides: Faculty -> faculty, Delegate -> delegate,
 *    anything else -> participation. Override with --map "AV Crew=participation" (repeatable).
 *
 * Existing recipients (matched by email) keep their certificates; new ones are added.
 * Without --certificate, their name, phone and category are also refreshed from the file.
 * Rows without a valid email get a placeholder noemailN@gmail.com; re-imports reuse the same
 * placeholder for the same name + phone.
 *
 * Usage:
 *   node scripts/import-certificate-recipients.js --file delegates.xlsx --token TOKEN --dry-run
 *   node scripts/import-certificate-recipients.js --file delegates.xlsx --token TOKEN
 *   node scripts/import-certificate-recipients.js --file workshop1.xlsx --certificate workshop-1 --token TOKEN
 *   node scripts/import-certificate-recipients.js --file list.csv --url https://your-strapi --token TOKEN
 */

const fs = require("fs");
const path = require("path");
const { parse } = require("csv-parse/sync");
const ExcelJS = require("exceljs");

const API_PATH = "/api/certificate-recipients";
const TEMPLATES_PATH = "/api/certificate-templates";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLACEHOLDER_PATTERN = /^noemail(\d+)@gmail\.com$/;

const NAME_KEYS = ["name", "full_name", "participant_name", "delegate_name", "candidate_name"];
const EMAIL_KEYS = ["email", "email_id", "e_mail", "mail", "email_address"];
const PHONE_KEYS = ["phone", "ph_no", "phone_no", "phone_number", "mobile", "mobile_no", "mobile_number", "contact"];
const CATEGORY_KEYS = ["category", "certificate", "certificate_type", "type", "role"];

const DEFAULT_CATEGORY_MAP = {
  faculty: "faculty",
  delegate: "delegate",
};
const DEFAULT_TEMPLATE_KEY = "participation";

function parseArgs(argv) {
  const args = {
    file: "",
    token: process.env.STRAPI_IMPORT_TOKEN || "",
    url: process.env.STRAPI_URL || "http://localhost:1337",
    dryRun: false,
    certificate: "",
    map: { ...DEFAULT_CATEGORY_MAP },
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
    } else if (arg === "--certificate" && next) {
      args.certificate = next.trim();
      i += 1;
    } else if (arg === "--map" && next) {
      const [category, key] = next.split("=");
      if (!category || !key) {
        console.error(`Invalid --map "${next}". Use --map "Category=template-key"`);
        process.exit(1);
      }
      args.map[normalizeKey(category)] = key.trim();
      i += 1;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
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

function pick(row, keys) {
  for (const key of keys) {
    if (row[key] != null && String(row[key]).trim() !== "") {
      return String(row[key]).trim();
    }
  }
  return "";
}

function personKey(name, phone) {
  return `${normalizeKey(name)}|${String(phone || "").replace(/\D/g, "")}`;
}

async function readXlsx(filePath) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];

  const headers = [];
  sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = normalizeKey(cell.text);
  });

  const rows = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const record = {};
    let hasValue = false;
    headers.forEach((header, col) => {
      if (!header) return;
      const text = String(row.getCell(col).text ?? "").trim();
      if (text) hasValue = true;
      record[header] = text;
    });
    if (hasValue) rows.push({ line: r, record });
  }
  return rows;
}

function readCsv(filePath) {
  const records = parse(fs.readFileSync(filePath, "utf8"), {
    columns: (header) => header.map(normalizeKey),
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
    bom: true,
  });
  return records.map((record, i) => ({ line: i + 2, record }));
}

function toRecipient(record, args) {
  const name = pick(record, NAME_KEYS).replace(/\s+/g, " ");
  const rawEmail = pick(record, EMAIL_KEYS).replace(/^mailto:/i, "").toLowerCase();
  const phone = pick(record, PHONE_KEYS).replace(/\.0$/, "");
  const category = pick(record, CATEGORY_KEYS).replace(/\s+/g, " ");

  if (!name) throw new Error(`name is missing${rawEmail ? ` for ${rawEmail}` : ""}`);

  let templateKey = args.certificate;
  if (!templateKey && category) {
    templateKey = args.map[normalizeKey(category)] || DEFAULT_TEMPLATE_KEY;
  }

  return {
    name,
    email: EMAIL_PATTERN.test(rawEmail) ? rawEmail : "",
    rawEmail,
    phone,
    category,
    templateKey,
  };
}

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

async function request(url, token, options = {}) {
  const res = await fetch(url, { ...options, headers: headers(token) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message || body?.message || `HTTP ${res.status}`);
  }
  return body;
}

async function fetchAll(baseUrl, apiPath, token, query = "") {
  const entries = [];
  let page = 1;
  while (true) {
    const url = `${baseUrl}${apiPath}?pagination[page]=${page}&pagination[pageSize]=100${query}`;
    const body = await request(url, token);
    entries.push(...(body.data || []));
    const pageCount = body.meta?.pagination?.pageCount || 1;
    if (page >= pageCount) break;
    page += 1;
  }
  return entries;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.file) {
    console.error("Missing --file path/to/recipients.xlsx (or .csv)");
    process.exit(1);
  }

  const filePath = path.resolve(args.file);
  if (!fs.existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".xls") {
    console.error("Old .xls files are not supported. Open in Excel and Save As .xlsx or CSV.");
    process.exit(1);
  }
  if (![".xlsx", ".csv"].includes(ext)) {
    console.error("Only .xlsx and .csv files are supported.");
    process.exit(1);
  }

  if (!args.token) {
    console.error("Missing API token. Pass --token YOUR_TOKEN");
    process.exit(1);
  }

  const rows = ext === ".xlsx" ? await readXlsx(filePath) : readCsv(filePath);
  console.log(`Read ${rows.length} row(s) from ${filePath}`);
  if (args.certificate) console.log(`All rows get certificate: ${args.certificate}`);

  const templates = await fetchAll(args.url, TEMPLATES_PATH, args.token);
  const templateByKey = new Map(templates.map((t) => [t.key, t]));
  console.log(
    `Certificate templates in Strapi: ${templates.map((t) => t.key).join(", ") || "(none)"}`
  );

  const existingList = await fetchAll(
    args.url,
    API_PATH,
    args.token,
    "&populate[certificate_templates][fields][0]=key"
  );
  const existingByEmail = new Map();
  const placeholderByPerson = new Map();
  let nextPlaceholder = 1;
  for (const entry of existingList) {
    const email = String(entry.email || "").toLowerCase();
    existingByEmail.set(email, entry);
    const match = email.match(PLACEHOLDER_PATTERN);
    if (match) {
      placeholderByPerson.set(personKey(entry.name, entry.phone), email);
      nextPlaceholder = Math.max(nextPlaceholder, Number(match[1]) + 1);
    }
  }
  console.log(`Existing recipients in Strapi: ${existingList.length}`);

  const unique = new Map();
  let invalid = 0;
  let placeholders = 0;
  for (const { line, record } of rows) {
    try {
      const recipient = toRecipient(record, args);
      if (!recipient.email) {
        const key = personKey(recipient.name, recipient.phone);
        let email = placeholderByPerson.get(key);
        if (!email) {
          email = `noemail${nextPlaceholder}@gmail.com`;
          nextPlaceholder += 1;
          placeholderByPerson.set(key, email);
        }
        recipient.email = email;
        placeholders += 1;
        if (recipient.rawEmail) {
          console.warn(`NOTE line ${line}  invalid email "${recipient.rawEmail}" -> ${email}`);
        }
      }

      const current = unique.get(recipient.email);
      if (current) {
        if (recipient.templateKey) current.recipient.templateKeys.add(recipient.templateKey);
        console.warn(`MERGE line ${line}  duplicate email in file: ${recipient.email}`);
        continue;
      }
      recipient.templateKeys = new Set(recipient.templateKey ? [recipient.templateKey] : []);
      unique.set(recipient.email, { line, recipient });
    } catch (error) {
      invalid += 1;
      console.error(`FAIL line ${line}  ${error.message}`);
    }
  }

  const missingKeys = new Set();
  for (const { recipient } of unique.values()) {
    for (const key of recipient.templateKeys) {
      if (!templateByKey.has(key)) missingKeys.add(key);
    }
  }
  if (missingKeys.size > 0) {
    console.error(
      `\nThese certificate keys do not exist in Strapi: ${[...missingKeys].join(", ")}\n` +
        "Create them in Admin -> Content Manager -> Certificate Template first. Nothing was written."
    );
    process.exitCode = 1;
    return;
  }

  if (args.dryRun) console.log("Dry run — nothing will be written.\n");

  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let failed = 0;
  const perTemplate = {};

  for (const { line, recipient } of unique.values()) {
    const current = existingByEmail.get(recipient.email);
    const linkedKeys = new Set((current?.certificate_templates || []).map((t) => t.key));
    const newKeys = [...recipient.templateKeys].filter((key) => !linkedKeys.has(key));
    const connect = newKeys.map((key) => templateByKey.get(key).documentId);
    const label = [...recipient.templateKeys].join("+") || "-";
    for (const key of recipient.templateKeys) perTemplate[key] = (perTemplate[key] || 0) + 1;

    try {
      if (current) {
        const data = {};
        if (!args.certificate) {
          if (recipient.name !== current.name) data.name = recipient.name;
          if (recipient.phone && recipient.phone !== current.phone) data.phone = recipient.phone;
          if (recipient.category && recipient.category !== current.category) {
            data.category = recipient.category;
          }
        }
        if (connect.length > 0) data.certificate_templates = { connect };

        if (Object.keys(data).length === 0) {
          unchanged += 1;
          continue;
        }
        if (!args.dryRun) {
          await request(`${args.url}${API_PATH}/${current.documentId}`, args.token, {
            method: "PUT",
            body: JSON.stringify({ data }),
          });
        }
        updated += 1;
        console.log(`UPDATE  ${recipient.email}  ${data.name ?? current.name}  [${label}]`);
      } else {
        const data = {
          name: recipient.name,
          email: recipient.email,
          ...(recipient.phone ? { phone: recipient.phone } : {}),
          ...(recipient.category ? { category: recipient.category } : {}),
          ...(connect.length > 0 ? { certificate_templates: { connect } } : {}),
        };
        if (!args.dryRun) {
          await request(`${args.url}${API_PATH}`, args.token, {
            method: "POST",
            body: JSON.stringify({ data }),
          });
        }
        created += 1;
        console.log(`CREATE  ${recipient.email}  ${recipient.name}  [${label}]`);
      }
    } catch (error) {
      failed += 1;
      console.error(`FAIL line ${line}  ${recipient.email}  ${error.message}`);
    }
  }

  console.log(`\nPeople per certificate: ${JSON.stringify(perTemplate)}`);
  console.log(`Placeholder emails used: ${placeholders}`);
  console.log(
    `Done. created=${created} updated=${updated} unchanged=${unchanged} invalid=${invalid} failed=${failed}`
  );
  if (failed > 0 || invalid > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
