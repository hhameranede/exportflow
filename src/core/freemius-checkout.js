import { Freemius } from "@freemius/sdk";
import { getFreemiusPreviewOrigin } from "./freemius-preview-origin.js";

const DEFAULT_PRODUCT_ID = "2";
const DEFAULT_DEVELOPER_PLAN_ID = "379";
const DEFAULT_PUBLIC_KEY = "pk_de5cf8f11ea2d0037fb0c50ca1818";
const PLAN_NAMES = Object.freeze({ developer: "Developer", pro: "Pro" });
const POSITIVE_ID = /^[1-9][0-9]{0,19}$/;

export class FreemiusCheckoutError extends Error {
  constructor(code, message, status = 503, cause = undefined) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "FreemiusCheckoutError";
    this.code = code;
    this.status = status;
  }
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function requiredId(value, field) {
  const id = String(value ?? "").trim();
  if (!POSITIVE_ID.test(id)) {
    throw new FreemiusCheckoutError("FREEMIUS_CONFIGURATION_INVALID", field + " is not configured.", 503);
  }
  return id;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function createFreemiusSandboxCheckoutOptions({
  env = {}, plan, user, FreemiusClient = Freemius,
} = {}) {
  if (env.FREEMIUS_SANDBOX_ENABLED !== "true") {
    throw new FreemiusCheckoutError("FREEMIUS_SANDBOX_DISABLED", "Freemius Sandbox testing is not enabled.", 404);
  }
  if (!Object.hasOwn(PLAN_NAMES, plan)) {
    throw new FreemiusCheckoutError("FREEMIUS_PLAN_INVALID", "Choose a supported ExportFlow paid plan.", 400);
  }

  const productId = requiredId(env.FREEMIUS_PRODUCT_ID || DEFAULT_PRODUCT_ID, "FREEMIUS_PRODUCT_ID");
  const developerPlanId = requiredId(env.FREEMIUS_PLAN_DEVELOPER_ID || DEFAULT_DEVELOPER_PLAN_ID, "FREEMIUS_PLAN_DEVELOPER_ID");
  const proPlanId = String(env.FREEMIUS_PLAN_PRO_ID || "").trim();
  let planId = developerPlanId;
  if (plan === "pro") {
    if (!POSITIVE_ID.test(proPlanId)) {
      throw new FreemiusCheckoutError("FREEMIUS_PLAN_NOT_CONFIGURED", "The Pro Sandbox plan is not configured yet.", 409);
    }
    if (proPlanId === developerPlanId) {
      throw new FreemiusCheckoutError("FREEMIUS_PLAN_ID_COLLISION", "Developer and Pro must use different Freemius Plan IDs.", 409);
    }
    planId = proPlanId;
  }

  const publicKey = nonEmpty(env.FREEMIUS_PUBLIC_KEY) ? env.FREEMIUS_PUBLIC_KEY.trim() : DEFAULT_PUBLIC_KEY;
  const apiKey = nonEmpty(env.FREEMIUS_API_KEY) ? env.FREEMIUS_API_KEY.trim() : "";
  const secretKey = nonEmpty(env.FREEMIUS_SECRET_KEY) ? env.FREEMIUS_SECRET_KEY.trim() : "";
  if (!publicKey || !apiKey || !secretKey) {
    throw new FreemiusCheckoutError("FREEMIUS_CREDENTIALS_MISSING", "Freemius server credentials are not configured.", 503);
  }

  const email = String(user?.email || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new FreemiusCheckoutError("VERIFIED_ACCOUNT_EMAIL_REQUIRED", "A verified ExportFlow account email is required.", 403);
  }

  try {
    const freemius = new FreemiusClient({ productId, apiKey, secretKey, publicKey });
    const checkout = await freemius.checkout.create({
      isSandbox: true,
      user: { email, ...(nonEmpty(user?.name) ? { name: user.name.trim() } : {}) },
      planId,
      title: "ExportFlow " + PLAN_NAMES[plan],
      withRecommendation: false,
    });
    checkout.setBillingCycle("monthly");
    const generated = checkout.getOptions();
    const sandbox = generated?.sandbox;
    if (!sandbox || !/^[a-f0-9]{32}$/i.test(sandbox.token || "") || !/^\d{9,12}$/.test(String(sandbox.ctx || ""))) {
      throw new Error("Freemius SDK did not return valid Sandbox parameters.");
    }

    // Hosted Checkout avoids browser popup/overlay blockers after the authenticated
    // server request and sends the customer to Freemius' dedicated checkout page.
    const generatedLink = checkout.getLink();
    let hostedCheckoutUrl;
    try {
      hostedCheckoutUrl = new URL(generatedLink);
    } catch {
      throw new Error("Freemius SDK did not return a valid Hosted Checkout URL.");
    }
    if (hostedCheckoutUrl.protocol !== "https:" || hostedCheckoutUrl.hostname !== "checkout.freemius.com") {
      throw new Error("Freemius SDK returned an untrusted Hosted Checkout URL.");
    }
    hostedCheckoutUrl.searchParams.set("sandbox", sandbox.token);
    hostedCheckoutUrl.searchParams.set("s_ctx_ts", String(sandbox.ctx));
    hostedCheckoutUrl.searchParams.set("user_email", email);
    hostedCheckoutUrl.searchParams.set("readonly_user", "true");
    hostedCheckoutUrl.searchParams.set("billing_cycle", "monthly");

    return Object.freeze({
      productId,
      publicKey,
      checkoutUrl: hostedCheckoutUrl.toString(),
      checkoutOptions: Object.freeze({
        plan_id: planId,
        user_email: email,
        readonly_user: true,
        billing_cycle: "monthly",
        title: "ExportFlow " + PLAN_NAMES[plan],
        sandbox: Object.freeze({ token: sandbox.token, ctx: String(sandbox.ctx) }),
      }),
    });
  } catch (error) {
    if (error instanceof FreemiusCheckoutError) throw error;
    throw new FreemiusCheckoutError("FREEMIUS_CHECKOUT_UNAVAILABLE", "Freemius could not prepare the Sandbox Checkout. Check the server-side Freemius configuration.", 503, error);
  }
}

export async function handleFreemiusCheckoutOptions(request, env = {}, auth) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/auth/freemius/checkout-options") return null;
  if (request.method !== "POST") {
    return jsonResponse({ error: { code: "METHOD_NOT_ALLOWED", message: "Use POST for Sandbox Checkout." } }, 405);
  }
  const previewOrigin = getFreemiusPreviewOrigin(env.FREEMIUS_PREVIEW_ORIGIN);
  const configuredAuthOrigin = getFreemiusPreviewOrigin(env.BETTER_AUTH_URL);
  const requestOrigin = getFreemiusPreviewOrigin(url.origin);
  if (env.FREEMIUS_SANDBOX_ENABLED !== "true" || !previewOrigin ||
      previewOrigin !== configuredAuthOrigin || requestOrigin !== previewOrigin) {
    return jsonResponse({ error: { code: "NOT_FOUND", message: "Sandbox Checkout is not available on this host." } }, 404);
  }

  const expectedOrigin = previewOrigin;
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (origin !== expectedOrigin || (fetchSite && fetchSite !== "same-origin")) {
    return jsonResponse({ error: { code: "ORIGIN_NOT_ALLOWED", message: "Checkout requests must come from the ExportFlow account site." } }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return jsonResponse({ error: { code: "JSON_REQUIRED", message: "A JSON request body is required." } }, 415);
  }
  if (request.headers.get("content-length") && Number(request.headers.get("content-length")) > 2048) {
    return jsonResponse({ error: { code: "REQUEST_TOO_LARGE", message: "The Checkout request is too large." } }, 413);
  }

  let payload;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > 2048) {
      return jsonResponse({ error: { code: "REQUEST_TOO_LARGE", message: "The Checkout request is too large." } }, 413);
    }
    payload = JSON.parse(body);
  } catch {
    return jsonResponse({ error: { code: "INVALID_JSON", message: "The Checkout request body is invalid." } }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 || typeof payload.plan !== "string") {
    return jsonResponse({ error: { code: "INVALID_CHECKOUT_REQUEST", message: "Only a paid plan selector is accepted." } }, 400);
  }
  if (!auth?.api || typeof auth.api.getSession !== "function") {
    return jsonResponse({ error: { code: "AUTH_UNAVAILABLE", message: "Account authentication is unavailable." } }, 503);
  }

  let session;
  try {
    session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
  } catch {
    return jsonResponse({ error: { code: "AUTH_SESSION_UNAVAILABLE", message: "Your ExportFlow session could not be checked." } }, 503);
  }
  if (!session?.user?.id || !session?.session?.id) {
    return jsonResponse({ error: { code: "UNAUTHORIZED", message: "Sign in to continue to Checkout." } }, 401);
  }
  if (session.user.emailVerified !== true) {
    return jsonResponse({ error: { code: "EMAIL_VERIFICATION_REQUIRED", message: "Verify your ExportFlow email before testing Checkout." } }, 403);
  }

  try {
    const result = await createFreemiusSandboxCheckoutOptions({
      env,
      plan: payload.plan,
      user: { email: session.user.email, name: session.user.name },
    });
    return jsonResponse(result, 200);
  } catch (error) {
    if (error instanceof FreemiusCheckoutError) {
      return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
    }
    return jsonResponse({ error: { code: "FREEMIUS_CHECKOUT_UNAVAILABLE", message: "Sandbox Checkout is temporarily unavailable." } }, 503);
  }
}
