/**
 * registration service
 */

import { factories } from "@strapi/strapi";
import {
  calculatePricing,
  type Membership,
  type TierKey,
} from "../../../config/pricing";
import {
  getRazorpayClient,
  getRazorpayKeyId,
  verifyPaymentSignature,
  verifyWebhookSignature,
} from "../../../utils/razorpay";
import {
  maskId,
  paymentError,
  paymentLog,
} from "../../../utils/payment-logger";

const UID = "api::registration.registration" as const;

const VALID_TIER_KEYS: TierKey[] = [
  "conference",
  "workshops",
  "accompanying",
  "international",
  "international-accompanying",
];

const VALID_MEMBERSHIPS: Membership[] = ["member", "non-member"];
const VALID_DESIGNATIONS = ["Member", "Non-Member", "Workshop Delegate"] as const;

export interface CheckoutPayload {
  name?: string;
  email?: string;
  phone?: string;
  institution?: string;
  city?: string;
  state?: string;
  iap_number?: string;
  medical_council_number?: string;
  designation?: string;
  tier_key?: string;
  membership?: string;
  workshops?: string[] | string;
  amount_label?: string;
  dob?: string;
}

export interface VerifyPaymentPayload {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
}

const SENIOR_PROOF_MAX_BYTES = 5 * 1024 * 1024;
const SENIOR_PROOF_EXTENSIONS = [".pdf", ".jpg", ".jpeg", ".png"];
const SENIOR_PROOF_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
];

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} is required`);
  }
  return value.trim();
}

function parseWorkshops(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      // Comma-separated fallback from multipart forms
      return value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function parseDob(value: unknown): string {
  const raw = assertString(value, "dob");
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) {
    throw new Error("dob must be a valid date in YYYY-MM-DD format");
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error("dob must be a valid date in YYYY-MM-DD format");
  }

  if (date.getTime() > Date.now()) {
    throw new Error("dob cannot be in the future");
  }

  return raw;
}

function calculateAge(dobIso: string): number {
  const [year, month, day] = dobIso.split("-").map(Number);
  const today = new Date();
  let age = today.getFullYear() - year;
  const monthDiff = today.getMonth() + 1 - month;
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < day)) {
    age -= 1;
  }
  return age;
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
  validateCheckoutPayload(payload: CheckoutPayload) {
    const name = assertString(payload.name, "name");
    const email = assertString(payload.email, "email");
    const phone = assertString(payload.phone, "phone");
    const tier_key = assertString(payload.tier_key, "tier_key") as TierKey;

    if (!VALID_TIER_KEYS.includes(tier_key)) {
      throw new Error(`Invalid tier_key: ${tier_key}`);
    }

    let membership: Membership | undefined;
    if (payload.membership != null && payload.membership !== "") {
      if (!VALID_MEMBERSHIPS.includes(payload.membership as Membership)) {
        throw new Error(`Invalid membership: ${payload.membership}`);
      }
      membership = payload.membership as Membership;
    }

    const designation =
      payload.designation &&
      (VALID_DESIGNATIONS as readonly string[]).includes(payload.designation)
        ? payload.designation
        : tier_key === "workshops"
          ? "Workshop Delegate"
          : membership === "non-member"
            ? "Non-Member"
            : "Member";

    const workshops = parseWorkshops(payload.workshops);
    const dob =
      payload.dob != null && String(payload.dob).trim() !== ""
        ? parseDob(payload.dob)
        : undefined;

    return {
      name,
      email,
      phone,
      institution:
        typeof payload.institution === "string"
          ? payload.institution.trim() || undefined
          : undefined,
      city:
        typeof payload.city === "string"
          ? payload.city.trim() || undefined
          : undefined,
      state:
        typeof payload.state === "string"
          ? payload.state.trim() || undefined
          : undefined,
      iap_number:
        typeof payload.iap_number === "string"
          ? payload.iap_number.trim() || undefined
          : undefined,
      medical_council_number:
        typeof payload.medical_council_number === "string"
          ? payload.medical_council_number.trim() || undefined
          : undefined,
      designation,
      tier_key,
      membership,
      workshops,
      dob,
      // Client label is display-only; pricing is recalculated server-side
      client_amount_label:
        typeof payload.amount_label === "string"
          ? payload.amount_label
          : undefined,
    };
  },

  validateSeniorProofFile(file: {
    name?: string;
    originalFilename?: string;
    type?: string;
    mime?: string;
    size?: number;
  }) {
    if (!file) {
      throw new Error("senior_proof file is required");
    }

    const filename = file.name || file.originalFilename || "";
    const mime = file.type || file.mime || "";
    const size = file.size ?? 0;

    if (size <= 0) {
      throw new Error("senior_proof file is required");
    }

    if (size > SENIOR_PROOF_MAX_BYTES) {
      throw new Error("Age proof file must be 5MB or smaller");
    }

    const ext = getExtension(filename);
    const extOk = SENIOR_PROOF_EXTENSIONS.includes(ext);
    const mimeOk =
      !mime ||
      SENIOR_PROOF_MIME_TYPES.includes(mime) ||
      mime === "application/octet-stream";

    if (!extOk && !mimeOk) {
      throw new Error("Age proof must be a PDF, JPG, or PNG file");
    }

    return file;
  },

  async checkout(payload: CheckoutPayload) {
    paymentLog(strapi, "info", "checkout.received", {
      email: payload.email,
      tier_key: payload.tier_key,
      membership: payload.membership,
      workshops_count: Array.isArray(payload.workshops)
        ? payload.workshops.length
        : 0,
      client_amount_label: payload.amount_label,
      has_dob: Boolean(payload.dob),
      key_id: maskId(process.env.RAZORPAY_KEY_ID, 12),
    });

    try {
      const data = this.validateCheckoutPayload(payload);

      const pricing = await calculatePricing(strapi, {
        tier_key: data.tier_key,
        membership: data.membership,
        workshops: data.workshops,
      });

      paymentLog(strapi, "info", "checkout.pricing", {
        tier_key: data.tier_key,
        membership: data.membership,
        workshops: data.workshops,
        amount: pricing.amount,
        currency: pricing.currency,
        amount_label: pricing.amount_label,
      });

      const registration = await strapi.documents(UID).create({
        data: {
          name: data.name,
          email: data.email,
          phone: data.phone,
          institution: data.institution,
          city: data.city,
          state: data.state,
          iap_number: data.iap_number,
          medical_council_number: data.medical_council_number,
          designation: data.designation,
          tier_key: data.tier_key,
          membership: data.membership,
          workshops: data.workshops,
          dob: data.dob,
          amount_label: pricing.amount_label,
          amount: pricing.amount,
          currency: pricing.currency,
          payment_status: "pending",
        },
        status: "published",
      });

      paymentLog(strapi, "info", "checkout.registration_created", {
        registration_id: registration.documentId,
        payment_status: "pending",
      });

      paymentLog(strapi, "info", "checkout.razorpay_order_create", {
        registration_id: registration.documentId,
        amount: pricing.amount,
        currency: pricing.currency,
      });

      let order: { id: string };
      try {
        order = await getRazorpayClient().orders.create({
          amount: pricing.amount,
          currency: pricing.currency,
          receipt: `reg_${registration.documentId}`.slice(0, 40),
          notes: {
            registration_id: String(registration.documentId),
            tier_key: data.tier_key,
          },
        });
      } catch (razorpayError) {
        paymentError(strapi, "checkout.razorpay_order_failed", razorpayError, {
          registration_id: registration.documentId,
          amount: pricing.amount,
          currency: pricing.currency,
        });
        throw razorpayError;
      }

      paymentLog(strapi, "info", "checkout.razorpay_order_created", {
        registration_id: registration.documentId,
        order_id: order.id,
        amount: pricing.amount,
        currency: pricing.currency,
      });

      await strapi.documents(UID).update({
        documentId: registration.documentId,
        data: {
          razorpay_order_id: order.id,
        },
        status: "published",
      });

      const response = {
        registration_id: registration.documentId,
        order_id: order.id,
        amount: pricing.amount,
        currency: pricing.currency,
        key_id: getRazorpayKeyId(),
      };

      paymentLog(strapi, "info", "checkout.success", {
        registration_id: response.registration_id,
        order_id: response.order_id,
        amount: response.amount,
        currency: response.currency,
        key_id: maskId(response.key_id, 12),
      });

      return response;
    } catch (error) {
      paymentError(strapi, "checkout.failed", error, {
        email: payload.email,
        tier_key: payload.tier_key,
      });
      throw error;
    }
  },

  async seniorRegister(payload: CheckoutPayload, uploadedFile: unknown) {
    paymentLog(strapi, "info", "senior_register.received", {
      email: payload.email,
      tier_key: payload.tier_key,
      membership: payload.membership,
      has_dob: Boolean(payload.dob),
      has_proof: Boolean(uploadedFile),
    });

    try {
      const data = this.validateCheckoutPayload(payload);
      if (!data.dob) {
        throw new Error("dob is required");
      }

      const age = calculateAge(data.dob);
      if (age <= 70) {
        throw new Error(
          "Senior free registration requires age greater than 70"
        );
      }

      const file = this.validateSeniorProofFile(
        normalizeUploadFile(uploadedFile) as {
          name?: string;
          originalFilename?: string;
          type?: string;
          mime?: string;
          size?: number;
        }
      );

      // Resolve currency from CMS pricing without charging
      const pricing = await calculatePricing(strapi, {
        tier_key: data.tier_key,
        membership: data.membership,
        workshops: data.workshops,
      });

      const uploaded = await strapi.plugin("upload").service("upload").upload({
        data: {
          fileInfo: {
            name:
              (file as { name?: string; originalFilename?: string }).name ||
              (file as { originalFilename?: string }).originalFilename ||
              "senior-proof",
            alternativeText: `Age proof for ${data.name}`,
            caption: `Senior registration age proof (${data.dob})`,
          },
        },
        files: file,
      });

      const media = Array.isArray(uploaded) ? uploaded[0] : uploaded;
      if (!media?.id) {
        throw new Error("Failed to upload age proof file");
      }

      const registration = await strapi.documents(UID).create({
        data: {
          name: data.name,
          email: data.email,
          phone: data.phone,
          institution: data.institution,
          city: data.city,
          state: data.state,
          iap_number: data.iap_number,
          medical_council_number: data.medical_council_number,
          designation: data.designation,
          tier_key: data.tier_key,
          membership: data.membership,
          workshops: data.workshops,
          dob: data.dob,
          senior_proof: media.id,
          amount_label: "Free",
          amount: 0,
          currency: pricing.currency,
          payment_status: "paid",
          payment_details: {
            verified_at: new Date().toISOString(),
            source: "senior-register",
            age,
            free_senior: true,
          } as unknown as Record<string, string>,
        },
        status: "published",
      });

      paymentLog(strapi, "info", "senior_register.success", {
        registration_id: registration.documentId,
        email: data.email,
        age,
        payment_status: "paid",
        amount: 0,
      });

      return {
        success: true,
        message: "Senior registration completed successfully",
        registration_id: registration.documentId,
        payment_status: "paid",
        amount: 0,
        amount_label: "Free",
      };
    } catch (error) {
      paymentError(strapi, "senior_register.failed", error, {
        email: payload.email,
        tier_key: payload.tier_key,
      });
      throw error;
    }
  },

  async findByOrderId(orderId: string) {
    const results = await strapi.documents(UID).findMany({
      filters: { razorpay_order_id: orderId },
      limit: 1,
    });

    return results[0] ?? null;
  },

  async markPaid(input: {
    documentId: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature?: string;
    payment_details?: object;
  }) {
    const existing = await strapi.documents(UID).findOne({
      documentId: input.documentId,
    });

    if (!existing) {
      throw new Error("Registration not found");
    }

    if (existing.payment_status === "paid") {
      paymentLog(strapi, "info", "mark_paid.already_paid", {
        registration_id: input.documentId,
        order_id: input.razorpay_order_id,
        payment_id: input.razorpay_payment_id,
      });
      return existing;
    }

    const updated = await strapi.documents(UID).update({
      documentId: input.documentId,
      data: {
        payment_status: "paid",
        razorpay_order_id: input.razorpay_order_id,
        razorpay_payment_id: input.razorpay_payment_id,
        razorpay_signature: input.razorpay_signature,
        // JSON field — cast through unknown for Strapi attribute typing
        payment_details: (input.payment_details ?? {
          verified_at: new Date().toISOString(),
          source: "verify-payment",
        }) as unknown as Record<string, string>,
      },
      status: "published",
    });

    paymentLog(strapi, "info", "mark_paid.success", {
      registration_id: input.documentId,
      order_id: input.razorpay_order_id,
      payment_id: input.razorpay_payment_id,
      payment_status: "paid",
    });

    return updated;
  },

  async verifyPayment(payload: VerifyPaymentPayload) {
    paymentLog(strapi, "info", "verify.received", {
      order_id: payload.razorpay_order_id,
      payment_id: payload.razorpay_payment_id,
      signature: maskId(payload.razorpay_signature, 10),
    });

    try {
      const razorpay_order_id = assertString(
        payload.razorpay_order_id,
        "razorpay_order_id"
      );
      const razorpay_payment_id = assertString(
        payload.razorpay_payment_id,
        "razorpay_payment_id"
      );
      const razorpay_signature = assertString(
        payload.razorpay_signature,
        "razorpay_signature"
      );

      const valid = verifyPaymentSignature({
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
      });

      paymentLog(strapi, valid ? "info" : "warn", "verify.signature", {
        order_id: razorpay_order_id,
        payment_id: razorpay_payment_id,
        valid,
      });

      if (!valid) {
        throw new Error("Invalid payment signature");
      }

      const registration = await this.findByOrderId(razorpay_order_id);
      if (!registration) {
        paymentLog(strapi, "warn", "verify.registration_not_found", {
          order_id: razorpay_order_id,
        });
        throw new Error("Registration not found for this order");
      }

      const updated = await this.markPaid({
        documentId: registration.documentId,
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        payment_details: {
          verified_at: new Date().toISOString(),
          source: "verify-payment",
        },
      });

      paymentLog(strapi, "info", "verify.success", {
        registration_id: updated.documentId,
        payment_status: updated.payment_status,
        order_id: razorpay_order_id,
        payment_id: razorpay_payment_id,
      });

      return {
        success: true,
        payment_status: updated.payment_status,
        registration_id: updated.documentId,
      };
    } catch (error) {
      paymentError(strapi, "verify.failed", error, {
        order_id: payload.razorpay_order_id,
        payment_id: payload.razorpay_payment_id,
      });
      throw error;
    }
  },

  async handleWebhook(rawBody: string, signature: string | undefined) {
    paymentLog(strapi, "info", "webhook.received", {
      has_signature: Boolean(signature),
      body_length: rawBody?.length ?? 0,
    });

    try {
      if (!signature) {
        throw new Error("Missing x-razorpay-signature header");
      }

      const valid = verifyWebhookSignature(rawBody, signature);
      paymentLog(strapi, valid ? "info" : "warn", "webhook.signature", {
        valid,
      });

      if (!valid) {
        throw new Error("Invalid webhook signature");
      }

      const event = JSON.parse(rawBody) as {
        event?: string;
        payload?: {
          payment?: {
            entity?: {
              id?: string;
              order_id?: string;
              status?: string;
              amount?: number;
              currency?: string;
              [key: string]: unknown;
            };
          };
        };
      };

      const paymentEntity = event.payload?.payment?.entity;
      const orderId = paymentEntity?.order_id;
      const paymentId = paymentEntity?.id;

      paymentLog(strapi, "info", "webhook.event", {
        event: event.event,
        order_id: orderId,
        payment_id: paymentId,
        payment_status: paymentEntity?.status,
        amount: paymentEntity?.amount,
        currency: paymentEntity?.currency,
      });

      const successEvents = new Set([
        "payment.captured",
        "payment.authorized",
        "order.paid",
      ]);

      if (!event.event || !successEvents.has(event.event)) {
        paymentLog(strapi, "info", "webhook.ignored", {
          event: event.event,
          reason: "not_a_success_event",
        });
        return { success: true, ignored: true, event: event.event };
      }

      if (!orderId || !paymentId) {
        throw new Error("Webhook payload missing order_id or payment id");
      }

      const registration = await this.findByOrderId(orderId);
      if (!registration) {
        paymentLog(strapi, "warn", "webhook.registration_not_found", {
          order_id: orderId,
          payment_id: paymentId,
        });
        return {
          success: true,
          ignored: true,
          reason: "registration_not_found",
        };
      }

      if (registration.payment_status === "paid") {
        paymentLog(strapi, "info", "webhook.already_paid", {
          registration_id: registration.documentId,
          order_id: orderId,
        });
        return {
          success: true,
          already_paid: true,
          registration_id: registration.documentId,
        };
      }

      const updated = await this.markPaid({
        documentId: registration.documentId,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        payment_details: {
          verified_at: new Date().toISOString(),
          source: "webhook",
          event: event.event,
          payment: paymentEntity,
        },
      });

      paymentLog(strapi, "info", "webhook.success", {
        registration_id: updated.documentId,
        payment_status: updated.payment_status,
        event: event.event,
        order_id: orderId,
        payment_id: paymentId,
      });

      return {
        success: true,
        payment_status: updated.payment_status,
        registration_id: updated.documentId,
      };
    } catch (error) {
      paymentError(strapi, "webhook.failed", error);
      throw error;
    }
  },
}));
