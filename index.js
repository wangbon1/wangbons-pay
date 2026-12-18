import { WaffoPancake, verifyWebhook } from '@waffo/pancake-ts';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return json({ ok: true, service: 'wangbons-pay', env: env.WAFFO_ENV || 'prod' });
    }

    // 买家点 Buy 后到这里：服务端用私钥创建 Waffo 匿名结账会话，再 302 到托管收银台
    if (url.pathname === '/api/checkout') {
      try {
        const client = new WaffoPancake({
          merchantId: env.WAFFO_MERCHANT_ID,
          privateKey: env.WAFFO_PRIVATE_KEY,
          environment: env.WAFFO_ENV || 'prod',
        });
        const result = await client.checkout.anonymous.create({
          productId: env.WAFFO_PRODUCT_ID,
          currency: 'USD',
          successUrl: env.WAFFO_SUCCESS_URL || 'https://shop.wangbon.xyz/',
          language: 'en',
        });
        return Response.redirect(result.checkoutUrl, 302);
      } catch (e) {
        return json({ error: 'checkout_unavailable', message: String(e?.message || e).slice(0, 200) }, 502);
      }
    }

    // Waffo 付款/结账等事件回调：必须对原始请求体验签，再用解析后的对象
    if (url.pathname === '/webhook/waffo') {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      const raw = await request.text();
      let event;
      try {
        // 不传 environment：SDK 会先试 prod 再试 test 公钥（审核期 test webhook 也能收）
        event = verifyWebhook(raw, request.headers.get('x-waffo-signature'));
      } catch (e) {
        return json({ error: 'bad_signature' }, 401);
      }
      const key = 'event:' + new Date().toISOString() + ':' + crypto.randomUUID();
      try {
        if (env.ORDERS) await env.ORDERS.put(key, raw, { expirationTtl: 60 * 60 * 24 * 60 });
      } catch (e) {
        return json({ error: 'store_failed' }, 500);
      }
      return json({ received: true, type: event?.type || event?.eventType || 'unknown' });
    }

    return json({ error: 'not_found' }, 404);
  },
};
