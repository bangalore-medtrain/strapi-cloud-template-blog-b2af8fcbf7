/**
 * certificate-recipient service
 */

import fs from "fs/promises";
import path from "path";
import { factories } from "@strapi/strapi";
import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  type PDFFont,
  type PDFImage,
} from "pdf-lib";

const UID = "api::certificate-recipient.certificate-recipient" as const;
const SETTING_UID = "api::certificate-setting.certificate-setting" as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME_WIDTH_RATIO = 0.85;
const MIN_FONT_SIZE = 8;

const FONT_MAP: Record<string, StandardFonts> = {
  "Times-Bold": StandardFonts.TimesRomanBold,
  "Helvetica-Bold": StandardFonts.HelveticaBold,
  "Courier-Bold": StandardFonts.CourierBold,
};

export class CertificateError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const FALLBACK_KEY = "certificate";

type TemplateMedia = {
  url?: string;
  mime?: string;
  ext?: string;
};

type CertificateOption = {
  key: string;
  title: string;
  layout: Record<string, unknown>;
};

export function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function parseHexColor(value: unknown) {
  const hex = typeof value === "string" ? value.trim().replace(/^#/, "") : "";
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return rgb(0, 0, 0);
  }
  const num = parseInt(full, 16);
  return rgb(((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255);
}

// Standard PDF fonts only support WinAnsi characters
function toPrintableName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toFileSafe(name: string): string {
  return (
    name
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "certificate"
  );
}

function toNumber(value: unknown, fallback: number): number {
  const num = typeof value === "string" ? Number(value) : (value as number);
  return typeof num === "number" && Number.isFinite(num) ? num : fallback;
}

// Draws the image on a new page, turned counter-clockwise by `rotation` so it reads upright
function addImagePage(pdf: PDFDocument, image: PDFImage, rotation: unknown) {
  const { width: w, height: h } = image;
  switch (rotation) {
    case "rotate_left": {
      const page = pdf.addPage([h, w]);
      page.drawImage(image, { x: h, y: 0, width: w, height: h, rotate: degrees(90) });
      return;
    }
    case "rotate_right": {
      const page = pdf.addPage([h, w]);
      page.drawImage(image, { x: 0, y: w, width: w, height: h, rotate: degrees(270) });
      return;
    }
    case "upside_down": {
      const page = pdf.addPage([w, h]);
      page.drawImage(image, { x: w, y: h, width: w, height: h, rotate: degrees(180) });
      return;
    }
    default: {
      const page = pdf.addPage([w, h]);
      page.drawImage(image, { x: 0, y: 0, width: w, height: h });
    }
  }
}

function fitFontSize(font: PDFFont, text: string, size: number, maxWidth: number) {
  let current = size;
  while (current > MIN_FONT_SIZE && font.widthOfTextAtSize(text, current) > maxWidth) {
    current -= 1;
  }
  return current;
}

export default factories.createCoreService(UID, ({ strapi }) => ({
  async loadTemplateBytes(media: TemplateMedia): Promise<Uint8Array> {
    const url = media.url || "";
    if (!url) {
      throw new CertificateError("Certificate template is not configured", 503);
    }

    if (/^https?:\/\//i.test(url)) {
      const res = await fetch(url);
      if (!res.ok) {
        throw new CertificateError("Could not load certificate template", 503);
      }
      return new Uint8Array(await res.arrayBuffer());
    }

    const publicDir = strapi.dirs.static.public;
    const filePath = path.join(publicDir, url.replace(/^\/+/, ""));
    return new Uint8Array(await fs.readFile(filePath));
  },

  async renderCertificate(name: string, setting: Record<string, unknown>) {
    const templateUrl =
      typeof setting.template_url === "string" ? setting.template_url.trim() : "";
    let media = setting.template as TemplateMedia | null;
    if (templateUrl) {
      if (!/^https?:\/\//i.test(templateUrl)) {
        throw new CertificateError("Certificate template URL must start with http(s)://", 503);
      }
      media = { url: templateUrl, ext: path.extname(new URL(templateUrl).pathname) };
    }
    if (!media) {
      throw new CertificateError("Certificate template is not configured", 503);
    }

    const bytes = await this.loadTemplateBytes(media);
    const mime = (media.mime || "").toLowerCase();
    const ext = (media.ext || "").toLowerCase();

    let pdf: PDFDocument;
    if (mime === "application/pdf" || ext === ".pdf") {
      pdf = await PDFDocument.load(bytes);
    } else if (mime === "image/png" || ext === ".png") {
      pdf = await PDFDocument.create();
      addImagePage(pdf, await pdf.embedPng(bytes), setting.template_rotation);
    } else if (["image/jpeg", "image/jpg"].includes(mime) || [".jpg", ".jpeg"].includes(ext)) {
      pdf = await PDFDocument.create();
      addImagePage(pdf, await pdf.embedJpg(bytes), setting.template_rotation);
    } else {
      throw new CertificateError("Certificate template must be a PDF, PNG, or JPG", 503);
    }

    const page = pdf.getPage(0);
    const { width: pageWidth, height: pageHeight } = page.getSize();

    const font = await pdf.embedFont(
      FONT_MAP[String(setting.font)] ?? StandardFonts.TimesRomanBold
    );
    const text = toPrintableName(name);
    const size = fitFontSize(
      font,
      text,
      toNumber(setting.font_size, 32),
      toNumber(setting.name_max_width, pageWidth * MAX_NAME_WIDTH_RATIO)
    );
    const textWidth = font.widthOfTextAtSize(text, size);

    const hasNameX = setting.name_x != null && setting.name_x !== "";
    const x =
      setting.center_name === false && hasNameX
        ? toNumber(setting.name_x, 0)
        : toNumber(setting.name_x, pageWidth / 2) - textWidth / 2;
    const y = toNumber(setting.name_y, pageHeight / 2 );

    page.drawText(text, {
      x,
      y,
      size,
      font,
      color: parseHexColor(setting.font_color),
    });

    return pdf.save();
  },

  async findRecipient(rawEmail: unknown) {
    const email = normalizeEmail(rawEmail);
    if (!email || !EMAIL_PATTERN.test(email)) {
      throw new CertificateError("Please enter a valid email address", 400);
    }

    const recipient = await strapi.documents(UID).findFirst({
      filters: { email: { $eqi: email } },
      populate: ["certificate_templates"],
    });
    if (!recipient) {
      throw new CertificateError("No certificate found for this email", 404);
    }
    return { email, recipient: recipient as unknown as Record<string, unknown> };
  },

  async loadFallbackSetting() {
    const setting = await strapi.documents(SETTING_UID).findFirst({
      populate: ["template"],
    });
    if (!setting || setting.enabled === false) return null;
    return setting as unknown as Record<string, unknown>;
  },

  // Recipients with no linked templates get the single Certificate Setting template
  async resolveCertificates(recipient: Record<string, unknown>): Promise<CertificateOption[]> {
    const linked = (recipient.certificate_templates ?? []) as Record<string, unknown>[];
    if (linked.length > 0) {
      const enabled = linked
        .filter((t) => t.enabled !== false)
        .sort(
          (a, b) =>
            toNumber(a.sort_order, 0) - toNumber(b.sort_order, 0) ||
            String(a.title ?? "").localeCompare(String(b.title ?? ""))
        )
        .map((t) => ({ key: String(t.key), title: String(t.title ?? t.key), layout: t }));
      if (enabled.length === 0) {
        throw new CertificateError("Certificate download is not available right now", 503);
      }
      return enabled;
    }

    const setting = await this.loadFallbackSetting();
    if (!setting) {
      throw new CertificateError("Certificate download is not available right now", 503);
    }
    return [{ key: FALLBACK_KEY, title: "Certificate", layout: setting }];
  },

  async lookupForEmail(rawEmail: unknown) {
    const { recipient } = await this.findRecipient(rawEmail);
    const certificates: CertificateOption[] = await this.resolveCertificates(recipient);
    return {
      name: String(recipient.name ?? "").trim(),
      certificates: certificates.map(({ key, title }) => ({ key, title })),
    };
  },

  async generateForEmail(rawEmail: unknown, rawKey?: unknown) {
    const { email, recipient } = await this.findRecipient(rawEmail);
    const certificates: CertificateOption[] = await this.resolveCertificates(recipient);
    const key = typeof rawKey === "string" ? rawKey.trim() : "";

    if (!key && certificates.length > 1) {
      throw new CertificateError("Please choose a certificate", 400);
    }
    const chosen = key ? certificates.find((c) => c.key === key) : certificates[0];
    if (!chosen) {
      throw new CertificateError("This certificate is not available for this email", 404);
    }

    const name = String(recipient.name ?? "").trim();
    const bytes = await this.renderCertificate(name, chosen.layout);

    const documentId = String(recipient.documentId);
    await strapi.documents(UID).update({
      documentId,
      data: {
        download_count: toNumber(recipient.download_count, 0) + 1,
        last_downloaded_at: new Date().toISOString(),
      },
    });

    strapi.log.info(
      `[certificate][download] ${JSON.stringify({ email, documentId, certificate: chosen.key })}`
    );

    return {
      bytes,
      filename: `PAAICON-${toFileSafe(chosen.title)}-${toFileSafe(name)}.pdf`,
    };
  },
}));
