/**
 * abstract-submission service
 */

import { factories } from "@strapi/strapi";

const UID = "api::abstract-submission.abstract-submission" as const;

const CATEGORIES = [
  "Pediatric Asthma",
  "Food Allergy",
  "Drug Allergy",
  "Allergic Rhinitis",
  "Atopic Dermatitis",
  "Urticaria & Angioedema",
  "Primary Immunodeficiency Disorders",
  "Anaphylaxis",
  "Immunotherapy",
  "Others",
] as const;

const TYPES = ["Oral", "Poster"] as const;

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTENSIONS = [".pdf", ".doc", ".docx"];
const ALLOWED_MIME_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

export type AbstractSubmitInput = {
  author_name?: string;
  email?: string;
  phone?: string;
  institution?: string;
  co_authors?: string;
  title?: string;
  category?: string;
  type?: string;
};

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} is required`);
  }
  return value.trim();
}

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

function normalizeUploadFile(file: unknown) {
  if (!file) return null;
  if (Array.isArray(file)) return file[0] ?? null;
  return file;
}

export default factories.createCoreService(UID, ({ strapi }) => ({
  validateSubmitPayload(payload: AbstractSubmitInput) {
    const author_name = assertString(payload.author_name, "author_name");
    const email = assertString(payload.email, "email");
    const phone = assertString(payload.phone, "phone");
    const institution = assertString(payload.institution, "institution");
    const title = assertString(payload.title, "title");
    const category = assertString(payload.category, "category");
    const type = assertString(payload.type, "type");

    if (!(CATEGORIES as readonly string[]).includes(category)) {
      throw new Error(`Invalid category: ${category}`);
    }

    if (!(TYPES as readonly string[]).includes(type)) {
      throw new Error(`Invalid type: ${type}`);
    }

    return {
      author_name,
      email,
      phone,
      institution,
      co_authors:
        typeof payload.co_authors === "string"
          ? payload.co_authors.trim() || undefined
          : undefined,
      title,
      category,
      type,
    };
  },

  validateAbstractFile(file: {
    name?: string;
    originalFilename?: string;
    type?: string;
    mime?: string;
    size?: number;
  }) {
    if (!file) {
      throw new Error("Abstract file is required");
    }

    const filename = file.name || file.originalFilename || "";
    const mime = file.type || file.mime || "";
    const size = file.size ?? 0;

    if (size <= 0) {
      throw new Error("Abstract file is required");
    }

    if (size > MAX_FILE_BYTES) {
      throw new Error("File must be 10MB or smaller");
    }

    const ext = getExtension(filename);
    const extOk = ALLOWED_EXTENSIONS.includes(ext);
    const mimeOk =
      !mime ||
      ALLOWED_MIME_TYPES.includes(mime) ||
      mime.includes("officedocument") ||
      mime === "application/octet-stream";

    if (!extOk && !mimeOk) {
      throw new Error("Only PDF, DOC, or DOCX files are allowed");
    }

    return file;
  },

  async submit(payload: AbstractSubmitInput, uploadedFile: unknown) {
    const data = this.validateSubmitPayload(payload);
    const file = this.validateAbstractFile(
      normalizeUploadFile(uploadedFile) as {
        name?: string;
        originalFilename?: string;
        type?: string;
        mime?: string;
        size?: number;
      }
    );

    strapi.log.info(
      `[abstract][submit.received] ${JSON.stringify({
        email: data.email,
        category: data.category,
        type: data.type,
        title: data.title,
        file: (file as { name?: string; originalFilename?: string }).name ||
          (file as { originalFilename?: string }).originalFilename,
      })}`
    );

    const uploaded = await strapi.plugin("upload").service("upload").upload({
      data: {
        fileInfo: {
          name:
            (file as { name?: string; originalFilename?: string }).name ||
            (file as { originalFilename?: string }).originalFilename ||
            "abstract",
          alternativeText: `Abstract: ${data.title}`,
          caption: data.title,
        },
      },
      files: file,
    });

    const media = Array.isArray(uploaded) ? uploaded[0] : uploaded;
    if (!media?.id) {
      throw new Error("Failed to upload abstract file");
    }

    const entry = await strapi.documents(UID).create({
      data: {
        author_name: data.author_name,
        email: data.email,
        phone: data.phone,
        institution: data.institution,
        co_authors: data.co_authors,
        title: data.title,
        category: data.category,
        type: data.type,
        file: media.id,
        review_status: "pending",
      },
    });

    strapi.log.info(
      `[abstract][submit.success] ${JSON.stringify({
        documentId: entry.documentId,
        email: data.email,
        review_status: "pending",
      })}`
    );

    return {
      success: true,
      message: "Abstract submitted successfully",
      documentId: entry.documentId,
      review_status: "pending",
    };
  },
}));
