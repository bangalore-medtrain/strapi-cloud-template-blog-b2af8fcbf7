import { factories } from "@strapi/strapi";
import { CertificateError } from "../services/certificate-recipient";

const SERVICE_UID = "api::certificate-recipient.certificate-recipient" as const;

function handleError(
  ctx: { status: number; body: unknown },
  error: unknown,
  label: string,
  message: string
) {
  if (error instanceof CertificateError) {
    ctx.status = error.status;
    ctx.body = { success: false, message: error.message };
    return;
  }

  strapi.log.error(`[certificate][${label}.failed]`);
  strapi.log.error(error);
  ctx.status = 500;
  ctx.body = { success: false, message };
}

export default factories.createCoreController(SERVICE_UID, ({ strapi }) => ({
  async lookup(ctx) {
    try {
      const body = (ctx.request.body ?? {}) as Record<string, unknown>;
      const result = await strapi.service(SERVICE_UID).lookupForEmail(body.email);
      ctx.body = { success: true, ...result };
    } catch (error) {
      handleError(ctx, error, "lookup", "Certificate lookup failed");
    }
  },

  async download(ctx) {
    try {
      const body = (ctx.request.body ?? {}) as Record<string, unknown>;
      const { bytes, filename } = await strapi
        .service(SERVICE_UID)
        .generateForEmail(body.email, body.certificate);

      ctx.set("Content-Type", "application/pdf");
      ctx.set("Content-Disposition", `attachment; filename="${filename}"`);
      ctx.set("Access-Control-Expose-Headers", "Content-Disposition");
      ctx.body = Buffer.from(bytes);
    } catch (error) {
      handleError(ctx, error, "download", "Certificate download failed");
    }
  },
}));
