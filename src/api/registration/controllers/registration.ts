/**
 * registration controller
 */

import { factories } from "@strapi/strapi";
import { paymentError, paymentLog } from "../../../utils/payment-logger";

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
          message:
            error instanceof Error ? error.message : "Checkout failed",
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
          message:
            error instanceof Error
              ? error.message
              : "Payment verification failed",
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
          message:
            error instanceof Error ? error.message : "Webhook handling failed",
        };
      }
    },
  })
);
