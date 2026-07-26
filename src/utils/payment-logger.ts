/**
 * Structured payment-gateway logs for Razorpay flows.
 * Never logs key secrets or full signatures.
 */

type LogLevel = "info" | "warn" | "error" | "debug";

type StrapiLike = {
  log: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string | Error) => void;
    debug?: (msg: string) => void;
  };
};

function maskId(value?: string | null, keep = 8): string {
  if (!value) return "(empty)";
  if (value.length <= keep) return value;
  return `${value.slice(0, keep)}…`;
}

function formatPayload(data?: Record<string, unknown>): string {
  if (!data || Object.keys(data).length === 0) return "";
  try {
    return ` ${JSON.stringify(data)}`;
  } catch {
    return " [unserializable]";
  }
}

export function paymentLog(
  strapi: StrapiLike,
  level: LogLevel,
  step: string,
  data?: Record<string, unknown>
) {
  const message = `[payment][${step}]${formatPayload(data)}`;
  if (level === "error") {
    strapi.log.error(message);
  } else if (level === "warn") {
    strapi.log.warn(message);
  } else if (level === "debug" && strapi.log.debug) {
    strapi.log.debug(message);
  } else {
    strapi.log.info(message);
  }
}

/**
 * Razorpay rejects with plain objects such as
 * `{ statusCode, error: { code, description, reason, field } }`,
 * so `String(error)` would only yield "[object Object]".
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;

  if (error && typeof error === "object") {
    const candidate = error as {
      statusCode?: number;
      message?: string;
      description?: string;
      error?: {
        code?: string;
        description?: string;
        reason?: string;
        field?: string;
      };
    };

    const inner = candidate.error;
    const parts = [
      inner?.description ?? candidate.description ?? candidate.message,
      inner?.code,
      inner?.field ? `field=${inner.field}` : undefined,
      candidate.statusCode ? `status=${candidate.statusCode}` : undefined,
    ].filter(Boolean);

    if (parts.length > 0) return parts.join(" | ");

    try {
      return JSON.stringify(error);
    } catch {
      return "Unserializable error";
    }
  }

  return String(error);
}

export function paymentError(
  strapi: StrapiLike,
  step: string,
  error: unknown,
  data?: Record<string, unknown>
) {
  paymentLog(strapi, "error", step, {
    ...data,
    error: describeError(error),
  });
  if (error instanceof Error && error.stack) {
    strapi.log.error(error);
  }
}

export { maskId };
