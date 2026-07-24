export default {
  routes: [
    {
      method: "POST",
      path: "/payment/create-order",
      handler: "api::payment.payment.createOrder",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
  ],
};