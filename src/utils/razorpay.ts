import Razorpay from "razorpay";
import {
  validatePaymentVerification,
  validateWebhookSignature,
} from "razorpay/dist/utils/razorpay-utils";

let client: Razorpay | null = null;
let cachedKeyId: string | null = null;

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be set`);
  }
  return value;
}

export function getRazorpayClient(): Razorpay {
  const key_id = requireEnv("RAZORPAY_KEY_ID");
  const key_secret = requireEnv("RAZORPAY_KEY_SECRET");

  // Recreate client if keys changed (e.g. test → live after env update/restart)
  if (!client || cachedKeyId !== key_id) {
    client = new Razorpay({ key_id, key_secret });
    cachedKeyId = key_id;
  }

  return client;
}

export function getRazorpayKeyId(): string {
  return requireEnv("RAZORPAY_KEY_ID");
}

export function verifyPaymentSignature(input: {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}): boolean {
  const secret = requireEnv("RAZORPAY_KEY_SECRET");

  return validatePaymentVerification(
    {
      order_id: input.razorpay_order_id,
      payment_id: input.razorpay_payment_id,
    },
    input.razorpay_signature,
    secret
  );
}

export function verifyWebhookSignature(
  rawBody: string,
  signature: string
): boolean {
  const secret = requireEnv("RAZORPAY_WEBHOOK_SECRET");
  return validateWebhookSignature(rawBody, signature, secret);
}
