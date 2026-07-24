/**
 * Legacy payment stub — use registration checkout/verify/webhook instead.
 * Kept so the generated API folder remains valid; do not call these routes.
 */

import type { Core } from "@strapi/strapi";
import type { Context } from "koa";

export default ({ strapi }: { strapi: Core.Strapi }) => ({
  async createOrder(ctx: Context) {
    strapi.log.warn(
      "POST /api/payment/create-order is deprecated. Use POST /api/registrations/checkout."
    );
    ctx.status = 410;
    ctx.body = {
      success: false,
      message:
        "Deprecated. Use POST /api/registrations/checkout for registration payments.",
    };
  },
});
