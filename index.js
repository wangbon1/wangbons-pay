import { WaffoPancake, verifyWebhook } from '@waffo/pancake-ts';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function kitEmail(orderId) {
  const ref = esc(orderId);
  const text = [
    'Hi,',
    '',
    'Thank you for buying the Freelancer Invoice & Contract Kit. Your ZIP is attached to this email — it contains the six editable Google Docs / Google Sheets templates plus a short getting-started guide.',
    '',
    'How to use it: unzip, then upload the .docx / .xlsx files to Google Drive and open them with Google Docs / Sheets (or use Word / Excel). Replace the [bracketed] placeholders with your details.',
    '',
    'If anything is missing or the files will not open, reply to this email or write to wangbon3@outlook.com.',
    '',
    'Order reference: ' + ref,
    '',
    '— Wang Weixuan',
    'wangbons · https://shop.wangbon.xyz/',
  ].join('\n');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f3ea;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#15140f;line-height:1.6">
<div style="max-width:560px;margin:0 auto;background:#fffdf7;border:1px solid #ded8c8;border-radius:8px;padding:30px 32px">
<p style="font-family:Georgia,serif;font-size:22px;font-weight:700;margin:0 0 18px">wangbons<span style="color:#d94f2b">.</span></p>
<p>Hi,</p>
<p>Thank you for buying the <strong>Freelancer Invoice &amp; Contract Kit</strong>. Your ZIP is attached to this email — it contains the six editable Google Docs / Google Sheets templates plus a short getting-started guide.</p>
<p><strong>How to use it:</strong> unzip, then upload the <code>.docx</code> / <code>.xlsx</code> files to Google Drive and open them with Google Docs / Sheets (or use Word / Excel). Replace the [bracketed] placeholders with your details.</p>
<p>If anything is missing or the files will not open, reply to this email or write to <a href="mailto:wangbon3@outlook.com">wangbon3@outlook.com</a>.</p>
<p style="color:#5c594e;font-size:14px">Order reference: ${ref}</p>
<p style="margin-top:22px">— Wang Weixuan<br>wangbons · <a href="https://shop.wangbon.xyz/" style="color:#d94f2b">shop.wangbon.xyz</a></p>
</div></body></html>`;
  return { subject: 'Your Freelancer Invoice & Contract Kit', text, html };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return json({ ok: true, service: 'wangbons-pay', env: env.WAFFO_ENV || 'prod', emailConfigured: !!env.BREVO_API_KEY });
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
      const type = event?.eventType || event?.type || 'unknown';
      const eventKey = String(event?.eventId || event?.id || crypto.randomUUID());
      const key = 'event:' + new Date().toISOString() + ':' + crypto.randomUUID();
      try {
        if (env.ORDERS) await env.ORDERS.put(key, raw, { expirationTtl: 60 * 60 * 24 * 60 });
      } catch (e) {
        return json({ error: 'store_failed' }, 500);
      }

      // 一次性订单付款成功 → 用 Brevo 把模板 ZIP 附件发到买家邮箱（按 eventId 幂等）
      if (type === 'order.completed') {
        if (!env.BREVO_API_KEY) return json({ received: true, type, fulfillment: 'email_not_configured' });
        const doneKey = 'fulfilled:' + eventKey;
        if (await env.ORDERS.get(doneKey)) return json({ received: true, type, duplicate: true });

        const d = event.data || {};
        const buyer = d.buyerEmail || d.email;
        if (!buyer) return json({ received: true, type, fulfillment: 'no_buyer_email' });
        const zip = await env.ORDERS.get('kit:zip.b64');
        if (!zip) return json({ error: 'zip_missing' }, 500);

        const mail = kitEmail(d.orderId || eventKey);
        const payload = {
          sender: { name: 'wangbons', email: env.EMAIL_FROM || 'wangbon3@outlook.com' },
          to: [{ email: buyer }],
          subject: mail.subject,
          htmlContent: mail.html,
          textContent: mail.text,
          attachment: [{ content: zip, name: 'Freelancer-Invoice-Contract-Kit-v1.zip' }],
        };
        if (env.ORDER_BCC) payload.bcc = [{ email: env.ORDER_BCC }];

        const r = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!r.ok) {
          const detail = (await r.text()).slice(0, 300);
          return json({ error: 'email_failed', status: r.status, detail }, 502);
        }
        await env.ORDERS.put(doneKey, JSON.stringify({ orderId: d.orderId, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 365 });
        return json({ received: true, type, fulfilled: true });
      }

      return json({ received: true, type });
    }

    return json({ error: 'not_found' }, 404);
  },
};
