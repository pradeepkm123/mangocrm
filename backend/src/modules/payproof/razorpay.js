/**
 * Looks up a Razorpay payment id with the company's own Razorpay keys (Billing › Payment checks ›
 * Settings), never the server's subscription keys: the payment is in the company's own account.
 * Exported as an object so tests can stub the network. Nothing here pretends a check passed: no keys,
 * no answer or an error is reported as "not checked".
 */
export const razorpay = {
  async fetchPayment(keyId, secret, id) {
    const auth = Buffer.from(`${keyId}:${secret}`).toString('base64');
    let res;
    try {
      res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(id)}`, { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(10_000) });
    } catch {
      return { error: 'Razorpay could not be reached' };
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 404 || data?.error?.code === 'BAD_REQUEST_ERROR' && /does not exist/i.test(data?.error?.description || '')) return { notFound: true };
    if (res.status === 401) return { error: 'Razorpay refused the keys: check them in Payment checks › Settings' };
    if (!res.ok) return { error: data?.error?.description || `Razorpay error ${res.status}` };
    return { payment: { id: data.id, status: data.status, amount: data.amount, currency: data.currency, method: data.method } };
  },
};
