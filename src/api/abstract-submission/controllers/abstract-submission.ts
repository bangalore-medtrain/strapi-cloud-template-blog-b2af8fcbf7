/**
 * abstract-submission controller
 */

import { factories } from "@strapi/strapi";

export default factories.createCoreController(
  "api::abstract-submission.abstract-submission",
  ({ strapi }) => ({
    async submit(ctx) {
      try {
        const body = (ctx.request.body ?? {}) as Record<string, unknown>;
        const files = (ctx.request.files ?? {}) as Record<string, unknown>;

        const result = await strapi
          .service("api::abstract-submission.abstract-submission")
          .submit(body, files.file);

        ctx.body = result;
      } catch (error) {
        strapi.log.error("[abstract][submit.failed]");
        strapi.log.error(error);
        ctx.status = 400;
        ctx.body = {
          success: false,
          message:
            error instanceof Error ? error.message : "Abstract submission failed",
        };
      }
    },

    async find(ctx) {
      // Always include uploaded abstract file in list responses
      ctx.query = {
        ...ctx.query,
        populate: "*",
        sort: ctx.query.sort ?? "createdAt:desc",
      };

      const { data, meta } = await super.find(ctx);
      return { data, meta };
    },

    async findOne(ctx) {
      ctx.query = {
        ...ctx.query,
        populate: "*",
      };

      const { data, meta } = await super.findOne(ctx);
      return { data, meta };
    },
  })
);
