"use strict";

/**
 * Import certificate recipients (name, email, phone) from Excel (.xlsx) or CSV into Strapi.
 * Existing recipients are updated by email; nothing is deleted.
 *
 * Prerequisites:
 *  1. Strapi is running (local or production)
 *  2. API token from Admin → Settings → API Tokens (Full access)
 *
 * Usage:
 *   node scripts/import-certificate-recipients.js --file recipients.xlsx --token YOUR_TOKEN --dry-run
 *   node scripts/import-certificate-recipients.js --file recipients.xlsx --token YOUR_TOKEN
 *   node scripts/import-certificate-recipients.js --file recipients.csv --url https://your-strapi --token YOUR_TOKEN
 */

const fs = require("fs");
const path = require("path");
const { parse } = require("csv-parse/sync");
const ExcelJS = require("exceljs");

const API_PATH = "/api/certificate-recipients";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const NAME_KEYS = ["name", "full_name", "participant_name", "delegate_name", "candidate_name"];
const EMAIL_KEYS = ["email", "email_id", "e_mail", "mail", "email_address"];
const PHONE_KEYS = ["phone", "ph_no", "phone_no", "phone_number", "mobile", "mobile_no", "mobile_number", "contact"];

function parseArgs(argv) {
  const args = {
    file: "",
    token: process.env.STRAPI_IMPORT_TOKEN || "",
    url: process.env.STRAPI_URL || "http://localhost:1337",
    dryRun: false,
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

function toRecipient(record) {
  const name = pick(record, NAME_KEYS).replace(/\s+/g, " ");
  const email = pick(record, EMAIL_KEYS).replace(/^mailto:/i, "").toLowerCase();
  const phone = pick(record, PHONE_KEYS).replace(/\.0$/, "");

  if (!email) throw new Error("email is missing");
  if (!EMAIL_PATTERN.test(email)) throw new Error(`invalid email: ${email}`);
  if (!name) throw new Error(`name is missing for ${email}`);

  return { name, email, ...(phone ? { phone } : {}) };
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

async function fetchExisting(baseUrl, token) {
  const byEmail = new Map();
  let page = 1;
  while (true) {
    const url = `${baseUrl}${API_PATH}?pagination[page]=${page}&pagination[pageSize]=100`;
    const body = await request(url, token);
    for (const entry of body.data || []) {
      if (entry.email) byEmail.set(String(entry.email).toLowerCase(), entry);
    }
    const pageCount = body.meta?.pagination?.pageCount || 1;
    if (page >= pageCount) break;
    page += 1;
  }
  return byEmail;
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

  const unique = new Map();
  let invalid = 0;
  for (const { line, record } of rows) {
    try {
      const recipient = toRecipient(record);
      if (unique.has(recipient.email)) {
        console.warn(`SKIP line ${line}  duplicate email in file: ${recipient.email}`);
        continue;
      }
      unique.set(recipient.email, { line, recipient });
    } catch (error) {
      invalid += 1;
      console.error(`FAIL line ${line}  ${error.message}`);
    }
  }

  const existing = await fetchExisting(args.url, args.token);
  console.log(`Existing recipients in Strapi: ${existing.size}`);
  if (args.dryRun) console.log("Dry run — nothing will be written.\n");

  let created = 0;
  let updated = 0;
  let failed = 0;

  for (const { line, recipient } of unique.values()) {
    const current = existing.get(recipient.email);
    try {
      if (current) {
        if (!args.dryRun) {
          await request(`${args.url}${API_PATH}/${current.documentId}`, args.token, {
            method: "PUT",
            body: JSON.stringify({ data: recipient }),
          });
        }
        updated += 1;
        console.log(`UPDATE  ${recipient.email}  ${recipient.name}`);
      } else {
        if (!args.dryRun) {
          await request(`${args.url}${API_PATH}`, args.token, {
            method: "POST",
            body: JSON.stringify({ data: recipient }),
          });
        }
        created += 1;
        console.log(`CREATE  ${recipient.email}  ${recipient.name}`);
      }
    } catch (error) {
      failed += 1;
      console.error(`FAIL line ${line}  ${recipient.email}  ${error.message}`);
    }
  }

  console.log(
    `\nDone. created=${created} updated=${updated} invalid=${invalid} failed=${failed}`
  );
  if (failed > 0 || invalid > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
