import type { Core } from "@strapi/strapi";
import { seedPricingIfEmpty } from "./config/pricing";

export default {
  /**
   * An asynchronous register function that runs before
   * your application is initialized.
   */
  register(/* { strapi }: { strapi: Core.Strapi } */) {},

  /**
   * Seed CMS pricing rows once if empty so checkout works out of the box.
   * Edit amounts anytime in Content Manager → Registration Pricing.
   */
  async bootstrap({ strapi }: { strapi: Core.Strapi }) {
    try {
      await seedPricingIfEmpty(strapi);
    } catch (error) {
      strapi.log.error("[payment][pricing.seed] failed");
      strapi.log.error(error);
    }
  },
};
