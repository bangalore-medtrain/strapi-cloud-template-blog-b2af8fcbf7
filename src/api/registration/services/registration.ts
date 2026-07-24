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
  workshops?: string[];
  amount_label?: string;
}

export interface VerifyPaymentPayload {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} is required`);
  }
  return value.trim();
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

    const workshops = Array.isArray(payload.workshops) ? payload.workshops : [];

    return {
      name,
      email,
      phone,
      institution: payload.institution?.trim() || undefined,
      city: payload.city?.trim() || undefined,
      state: payload.state?.trim() || undefined,
      iap_number: payload.iap_number?.trim() || undefined,
      medical_council_number: payload.medical_council_number?.trim() || undefined,
      designation,
      tier_key,
      membership,
      workshops,
      // Client label is display-only; pricing is recalculated server-side
      client_amount_label: payload.amount_label,
    };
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
