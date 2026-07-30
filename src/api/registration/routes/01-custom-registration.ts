/**
 * Custom registration payment routes (loaded before core CRUD routes).
 */

export default {
  routes: [
    {
      method: "POST",
      path: "/registrations/checkout",
      handler: "api::registration.registration.checkout",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
    {
      method: "POST",
      path: "/registrations/senior-register",
      handler: "api::registration.registration.seniorRegister",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
    {
      method: "POST",
      path: "/registrations/verify-payment",
      handler: "api::registration.registration.verifyPayment",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
    {
      method: "POST",
      path: "/registrations/verify",
      handler: "api::registration.registration.verifyPayment",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
    {
      method: "POST",
      path: "/registrations/webhook",
      handler: "api::registration.registration.webhook",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
  ],
};
