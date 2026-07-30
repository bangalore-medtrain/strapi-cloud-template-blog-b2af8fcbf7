/**
 * registration controller
 */

import { factories } from "@strapi/strapi";
import {
  describeError,
  paymentError,
  paymentLog,
} from "../../../utils/payment-logger";

const UNPARSED_BODY = Symbol.for("unparsedBody");

export default factories.createCoreController(
  "api::registration.registration",
  ({ strapi }) => ({
    async checkout(ctx) {
      paymentLog(strapi, "info", "http.checkout", {
        ip: ctx.request.ip,
        method: ctx.request.method,
        path: ctx.request.path,
      });

      try {
        const body = (ctx.request.body ?? {}) as Record<string, unknown>;
        const result = await strapi
          .service("api::registration.registration")
          .checkout(body);

        ctx.body = result;
      } catch (error) {
        paymentError(strapi, "http.checkout_error", error);
        ctx.status = 400;
        ctx.body = {
          success: false,
          message: describeError(error) || "Checkout failed",
        };
      }
    },

    async seniorRegister(ctx) {
      paymentLog(strapi, "info", "http.senior_register", {
        ip: ctx.request.ip,
        method: ctx.request.method,
        path: ctx.request.path,
      });

      try {
        const body = (ctx.request.body ?? {}) as Record<string, unknown>;
        const files = (ctx.request.files ?? {}) as Record<string, unknown>;
        const result = await strapi
          .service("api::registration.registration")
          .seniorRegister(body, files.senior_proof);

        ctx.body = result;
      } catch (error) {
        paymentError(strapi, "http.senior_register_error", error);
        ctx.status = 400;
        ctx.body = {
          success: false,
          message: describeError(error) || "Senior registration failed",
        };
      }
    },

    async verifyPayment(ctx) {
      paymentLog(strapi, "info", "http.verify", {
        ip: ctx.request.ip,
        method: ctx.request.method,
        path: ctx.request.path,
      });

      try {
        const body = (ctx.request.body ?? {}) as Record<string, unknown>;
        const result = await strapi
          .service("api::registration.registration")
          .verifyPayment(body);

        ctx.body = result;
      } catch (error) {
        paymentError(strapi, "http.verify_error", error);
        ctx.status = 400;
        ctx.body = {
          success: false,
          message: describeError(error) || "Payment verification failed",
        };
      }
    },

    async webhook(ctx) {
      paymentLog(strapi, "info", "http.webhook", {
        ip: ctx.request.ip,
        method: ctx.request.method,
        path: ctx.request.path,
        has_signature: Boolean(ctx.request.headers["x-razorpay-signature"]),
      });

      try {
        const signature = ctx.request.headers["x-razorpay-signature"] as
          | string
          | undefined;

        const rawBody =
          (ctx.request.body as Record<symbol, string> | undefined)?.[
            UNPARSED_BODY
          ] ?? JSON.stringify(ctx.request.body ?? {});

        const result = await strapi
          .service("api::registration.registration")
          .handleWebhook(rawBody, signature);

        ctx.body = result;
      } catch (error) {
        paymentError(strapi, "http.webhook_error", error);
        ctx.status = 400;
        ctx.body = {
          success: false,
          message: describeError(error) || "Webhook handling failed",
        };
      }
    },
  })
);
