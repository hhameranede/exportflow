const LICENSE_EVENTS = new Set([
  "license.activated",
  "license.cancelled",
  "license.created",
  "license.deactivated",
  "license.deleted",
  "license.expired",
  "license.extended",
  "license.ownership.changed",
  "license.plan.changed",
  "license.quota.changed",
  "license.shortened",
  "license.updated",
]);

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function numericId(value, label) {
  const id = String(value ?? "").trim();
  if (!/^[1-9][0-9]{0,19}$/.test(id)) {
    throw new TypeError(label + " must be a positive numeric Freemius ID.");
  }
  return id;
}

export function getFreemiusConfig(env = {}) {
  const productId = nonEmpty(env.FREEMIUS_PRODUCT_ID) ? env.FREEMIUS_PRODUCT_ID.trim() : "";
  const apiKey = nonEmpty(env.FREEMIUS_API_KEY) ? env.FREEMIUS_API_KEY.trim() : "";
  const secretKey = nonEmpty(env.FREEMIUS_SECRET_KEY) ? env.FREEMIUS_SECRET_KEY.trim() : "";
  const plans = Object.freeze({
    developer: nonEmpty(env.FREEMIUS_PLAN_DEVELOPER_ID) ? env.FREEMIUS_PLAN_DEVELOPER_ID.trim() : "",
    pro: nonEmpty(env.FREEMIUS_PLAN_PRO_ID) ? env.FREEMIUS_PLAN_PRO_ID.trim() : "",
  });
  const configured = Boolean(productId && apiKey && secretKey && plans.developer && plans.pro);
  return Object.freeze({ configured, productId, apiKey, secretKey, plans });
}

export function createFreemiusHostedCheckoutUrl({
  productId,
  planId,
  email,
  cancelUrl = "https://exportflow.me/pricing",
} = {}) {
  const product = numericId(productId, "productId");
  const plan = numericId(planId, "planId");
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new TypeError("A valid account email is required for Freemius Checkout.");
  }
  let cancel;
  try {
    cancel = new URL(cancelUrl);
  } catch {
    throw new TypeError("cancelUrl must be an absolute HTTPS URL.");
  }
  if (cancel.protocol !== "https:" || cancel.origin !== "https://exportflow.me" ||
      cancel.username || cancel.password || cancel.hash) {
    throw new TypeError("cancelUrl must be an ExportFlow HTTPS URL.");
  }
  const url = new URL("https://checkout.freemius.com/product/" + product + "/plan/" + plan + "/");
  url.searchParams.set("user_email", normalizedEmail);
  url.searchParams.set("readonly_user", "true");
  url.searchParams.set("cancel_url", cancel.toString());
  return url.toString();
}

function toBytes(value) {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new TypeError("Webhook body must be raw text or bytes.");
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeHexEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" ||
      !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  let difference = 0;
  for (let index = 0; index < 64; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export async function verifyFreemiusWebhookSignature(rawBody, signature, secretKey) {
  if (!nonEmpty(secretKey) || !nonEmpty(signature)) return false;
  const body = toBytes(rawBody);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return constantTimeHexEqual(bytesToHex(digest), signature.trim());
}

export function parseFreemiusLicenseEvent(event) {
  if (!event || typeof event !== "object" || !LICENSE_EVENTS.has(event.type)) return null;
  const rawId = event.type === "license.deleted"
    ? event.data?.license_id
    : event.objects?.license?.id;
  if (rawId === undefined || rawId === null) return null;
  try {
    return Object.freeze({
      type: event.type,
      licenseId: numericId(rawId, "licenseId"),
      deleted: event.type === "license.deleted",
    });
  } catch {
    return null;
  }
}

export async function fetchFreemiusApiResource({
  productId,
  apiKey,
  resource,
  fetchImpl = fetch,
} = {}) {
  const product = numericId(productId, "productId");
  if (!nonEmpty(apiKey)) throw new TypeError("Freemius API key is required.");
  if (!nonEmpty(resource) || resource.startsWith("/") || resource.includes("..") ||
      !/^[a-z0-9_/-]+\.json$/i.test(resource)) {
    throw new TypeError("A valid product-scoped Freemius API resource is required.");
  }
  const response = await fetchImpl(
    "https://api.freemius.com/v1/products/" + product + "/" + resource,
    {
      method: "GET",
      headers: { authorization: "Bearer " + apiKey, accept: "application/json" },
    },
  );
  if (!response.ok) {
    const error = new Error("Freemius API request failed with status " + response.status + ".");
    error.status = response.status;
    throw error;
  }
  return await response.json();
}

export const FREEMIUS_LICENSE_EVENTS = Object.freeze([...LICENSE_EVENTS]);
