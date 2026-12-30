const ALLOWED_PRICE_IDS = new Set([
  "price_1UZjecAWnzblCVmWbKDzx9nT", // Classic Single
  "price_1UZjqMAWnzblCVmWumb9sPuV", // Lemon Honey Single
  "price_1UZjnvAWnzblCVmWxlOVLd4F", // Raspberry Single
  "price_1UarekAWnzblCVmWl7vXTmHn", // Classic Six-Pack
  "price_1UargqAWnzblCVmWap3RAhUx", // Lemon Honey Six-Pack
  "price_1UarfjAWnzblCVmW5ODHwDgD", // Raspberry Six-Pack
]);

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return (
    origin === "https://yertea.co" ||
    origin === "https://www.yertea.co" ||
    /^https:\/\/([a-z0-9-]+\.)?yertea-website\.pages\.dev$/i.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
  );
}

function buildCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allowedOrigin = origin && isAllowedOrigin(origin) ? origin : "https://yertea.co";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
    "Content-Type": "application/json",
  };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const corsHeaders = buildCorsHeaders(request);
  const requestOrigin = request.headers.get("Origin") || "";

  if (!isAllowedOrigin(requestOrigin)) {
    return new Response(
      JSON.stringify({ error: "Origin not permitted." }),
      { status: 403, headers: corsHeaders }
    );
  }

  try {
    if (!env.STRIPE_SECRET_KEY) {
      return new Response(
        JSON.stringify({ error: "Server configuration error: STRIPE_SECRET_KEY is missing in Cloudflare." }),
        { status: 500, headers: corsHeaders }
      );
    }

    const body = await request.json();
    const items = body.items;

    if (!Array.isArray(items) || items.length === 0 || items.length > 20) {
      return new Response(
        JSON.stringify({ error: "Your cart is empty or exceeds the item limit." }),
        { status: 400, headers: corsHeaders }
      );
    }

    const origin = new URL(request.url).origin;

    // Encode line_items into Stripe's form-urlencoded format
    const params = new URLSearchParams();
    params.append("mode", "payment");
    params.append("success_url", `${origin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`);
    params.append("cancel_url", `${origin}/?checkout=canceled#flavors`);
    params.append("billing_address_collection", "auto");
    params.append("shipping_address_collection[allowed_countries][0]", "US");
    params.append("allow_promotion_codes", "true");

    // Capture first-touch referral / AI-search attribution in Stripe Session metadata
    if (typeof body.referrer === "string" && body.referrer.trim()) {
      params.append("metadata[discovery_referrer]", body.referrer.trim().slice(0, 450));
    }

    // Optional post-purchase attribution field (Stripe requires strictly alphanumeric key & option values)
    params.append("custom_fields[0][key]", "howheard");
    params.append("custom_fields[0][type]", "dropdown");
    params.append("custom_fields[0][optional]", "true");
    params.append("custom_fields[0][label][type]", "custom");
    params.append("custom_fields[0][label][custom]", "How did you first hear about Yertea?");
    params.append("custom_fields[0][dropdown][options][0][label]", "AI Search (ChatGPT, Perplexity, Gemini)");
    params.append("custom_fields[0][dropdown][options][0][value]", "aisearch");
    params.append("custom_fields[0][dropdown][options][1][label]", "Google Search");
    params.append("custom_fields[0][dropdown][options][1][value]", "googlesearch");
    params.append("custom_fields[0][dropdown][options][2][label]", "Instagram / Facebook");
    params.append("custom_fields[0][dropdown][options][2][value]", "socialmedia");
    params.append("custom_fields[0][dropdown][options][3][label]", "Cleveland Farmers Market / Event");
    params.append("custom_fields[0][dropdown][options][3][value]", "farmersmarket");
    params.append("custom_fields[0][dropdown][options][4][label]", "Friend or Local Cafe / Venue");
    params.append("custom_fields[0][dropdown][options][4][value]", "wordofmouth");

    // Prevent $0 out-of-state parcel losses: offer $0 Northeast Ohio Local Pickup + $9.95 Regional Ground Shipping
    params.append("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
    params.append("shipping_options[0][shipping_rate_data][fixed_amount][amount]", "0");
    params.append("shipping_options[0][shipping_rate_data][fixed_amount][currency]", "usd");
    params.append("shipping_options[0][shipping_rate_data][display_name]", "Northeast Ohio Local Pickup / Delivery (Cleveland Area)");
    params.append("shipping_options[1][shipping_rate_data][type]", "fixed_amount");
    params.append("shipping_options[1][shipping_rate_data][fixed_amount][amount]", "995");
    params.append("shipping_options[1][shipping_rate_data][fixed_amount][currency]", "usd");
    params.append("shipping_options[1][shipping_rate_data][display_name]", "Regional Ground Parcel Shipping (US)");

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (!item || typeof item.price !== "string" || !ALLOWED_PRICE_IDS.has(item.price)) {
        return new Response(
          JSON.stringify({ error: "Invalid or unsupported product price ID." }),
          { status: 400, headers: corsHeaders }
        );
      }
      const qty = Math.max(1, Math.min(99, parseInt(item.quantity, 10) || 1));
      params.append(`line_items[${index}][price]`, item.price);
      params.append(`line_items[${index}][quantity]`, String(qty));
    }

    const stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.STRIPE_SECRET_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: params.toString()
    });

    const session = await stripeResponse.json();

    if (!stripeResponse.ok) {
      return new Response(
        JSON.stringify({ error: session.error?.message || "Stripe failed to create checkout session." }),
        { status: stripeResponse.status, headers: corsHeaders }
      );
    }

    return new Response(
      JSON.stringify({ url: session.url }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err.message || "Unexpected checkout error." }),
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function onRequestOptions(context) {
  const { request } = context;
  const corsHeaders = buildCorsHeaders(request);
  return new Response(null, {
    status: 204,
    headers: corsHeaders,
  });
}
