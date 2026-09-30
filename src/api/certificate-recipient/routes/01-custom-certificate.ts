/**
 * Public certificate download route (loaded before core CRUD routes).
 */

export default {
  routes: [
    {
      method: "POST",
      path: "/certificates/download",
      handler: "api::certificate-recipient.certificate-recipient.download",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
  ],
};
