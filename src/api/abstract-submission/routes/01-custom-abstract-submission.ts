/**
 * Custom abstract submission routes (loaded before core CRUD).
 */

export default {
  routes: [
    {
      method: "POST",
      path: "/abstract-submissions/submit",
      handler: "api::abstract-submission.abstract-submission.submit",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
    {
      method: "GET",
      path: "/abstract-submissions",
      handler: "api::abstract-submission.abstract-submission.find",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
    {
      method: "GET",
      path: "/abstract-submissions/:documentId",
      handler: "api::abstract-submission.abstract-submission.findOne",
      config: {
        auth: false,
        policies: [],
        middlewares: [],
      },
    },
  ],
};
