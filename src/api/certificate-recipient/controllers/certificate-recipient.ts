import { factories } from "@strapi/strapi";
import { CertificateError } from "../services/certificate-recipient";

export default factories.createCoreController(
  "api::certificate-recipient.certificate-recipient",
  ({ strapi }) => ({
    async download(ctx) {
      try {
        const body = (ctx.request.body ?? {}) as Record<string, unknown>;
        const { bytes, filename } = await strapi
          .service("api::certificate-recipient.certificate-recipient")
          .generateForEmail(body.email);

        ctx.set("Content-Type", "application/pdf");
        ctx.set("Content-Disposition", `attachment; filename="${filename}"`);
        ctx.set("Access-Control-Expose-Headers", "Content-Disposition");
        ctx.body = Buffer.from(bytes);
      } catch (error) {
        if (error instanceof CertificateError) {
          ctx.status = error.status;
          ctx.body = { success: false, message: error.message };
          return;
        }

        strapi.log.error("[certificate][download.failed]");
        strapi.log.error(error);
        ctx.status = 500;
        ctx.body = { success: false, message: "Certificate download failed" };
      }
    },
  })
);
