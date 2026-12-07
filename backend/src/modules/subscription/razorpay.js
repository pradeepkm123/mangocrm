import crypto from 'node:crypto';
import env from '../../config/env.js';
import { ApiError } from '../../utils/errors.js';
import { safeEqual } from '../../utils/crypto.js';

/**
 * Minimal Razorpay REST client (orders, payments). Used only when both keys are configured;
 * nothing here pretends a payment happened. Exported as an object so tests can stub the network.
 */
const BASE = 'https://api.razorpay.com/v1';

export const razorpayOn = () => Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
export const razorpayKeyId = () => env.RAZORPAY_KEY_ID;

async function call(method, path, body) {
  if (!razorpayOn()) throw new ApiError(409, 'PAYMENTS_NOT_CONFIGURED', 'Online payment is not set up on this server');
  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(502, 'PAYMENT_PROVIDER_UNREACHABLE', 'Could not reach Razorpay. Please try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', data?.error?.description || `Razorpay error ${res.status}`);
  return data;
}

export const rzp = {
  createOrder: ({ amount, receipt, notes }) => call('POST', '/orders', { amount, currency: 'INR', receipt, notes }),
  fetchPayment: (id) => call('GET', `/payments/${encodeURIComponent(id)}`),
  capture: (id, amount) => call('POST', `/payments/${encodeURIComponent(id)}/capture`, { amount, currency: 'INR' }),
};

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

/** Checkout handler signature: HMAC-SHA256(order_id|payment_id) with the key secret. */
export function checkoutSignatureValid(orderId, paymentId, signature) {
  if (!env.RAZORPAY_KEY_SECRET || !orderId || !paymentId || !signature) return false;
  return safeEqual(hmac(env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`), signature);
}

/** Webhook signature: HMAC-SHA256 of the exact request body with the webhook secret. */
export function webhookSignatureValid(rawBody, signature) {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !rawBody || !signature) return false;
  return safeEqual(hmac(env.RAZORPAY_WEBHOOK_SECRET, rawBody), signature);
}
