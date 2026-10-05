/**
 * Public certificate lookup and download routes (loaded before core CRUD routes).
 */

export default {
  routes: [
    {
      method: "POST",
      path: "/certificates/lookup",
      handler: "api::certificate-recipient.certificate-recipient.lookup",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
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
