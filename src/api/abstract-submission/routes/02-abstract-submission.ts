/**
 * abstract-submission core router
 */

import { factories } from "@strapi/strapi";

export default factories.createCoreRouter(
  "api::abstract-submission.abstract-submission",
  {
    config: {
      find: {
        auth: false,
      },
      findOne: {
        auth: false,
      },
    },
  }
);
