function jsonStringLiteral(value) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");
}

export function renderOwnerProvisioningPage({ userId } = {}) {
  if (typeof userId !== "string" || !/^[A-Za-z0-9_:@.-]{1,128}$/.test(userId)) {
    throw new TypeError("A valid verified owner user ID is required.");
  }

  const nonce = crypto.randomUUID();
  const ownerUserId = jsonStringLiteral(userId);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Preview Owner Provisioning — ExportFlow</title>
<style nonce="${nonce}">
:root{color-scheme:dark;font-family:Inter,ui-sans-serif,system-ui,sans-serif;background:#0b1020;color:#e8edf8}
body{margin:0;padding:28px 16px;min-height:100vh}
main{max-width:680px;margin:0 auto}
h1{font-size:1.55rem;margin:0 0 8px}
p{color:#aab6ce;line-height:1.55}
.card{border:1px solid #29344d;border-radius:14px;padding:18px;margin:16px 0;background:#111a2e}
.step{display:grid;gap:10px}
.step h2{font-size:1.05rem;margin:0}
label{font-size:.9rem;color:#c5d0e4}
input{width:100%;box-sizing:border-box;border:1px solid #435170;border-radius:9px;padding:12px;background:#0b1020;color:#fff;font-size:1rem}
button{border:0;border-radius:9px;padding:12px 16px;background:#dbeafe;color:#10213b;font-weight:700;font-size:.95rem}
button:disabled{opacity:.45}
.status{min-height:1.4em;font-size:.9rem;color:#aab6ce;overflow-wrap:anywhere}
.status[data-kind="success"]{color:#86efac}
.status[data-kind="error"]{color:#fca5a5}
small{color:#8796b2}
code{color:#dbeafe}
</style>
</head>
<body>
<main id="owner-provisioning">
<h1>Preview Owner Provisioning</h1>
<p>This private tool is available only to a freshly authenticated Preview Platform Owner. Every operation requires a new one-time Authenticator code. Codes are submitted directly to the same-origin step-up endpoint and are never stored by this page.</p>
<div class="card">
  <div class="step" id="policy-step">
    <h2>1. Create the internal Owner plan policy</h2>
    <p><code>owner-1b-monthly</code> · monthly · 1,000,000,000 API requests · <code>owner-1b-v1</code></p>
    <p>This mirrors the internal Owner request quota already used in Production. It is not EF Credits and is not a customer subscription limit.</p>
    <label for="policy-code">Current six-digit Authenticator code</label>
    <input id="policy-code" type="password" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" minlength="6">
    <button id="policy-submit" type="button">Create Owner policy</button>
    <div id="policy-status" class="status" aria-live="polite"></div>
  </div>
</div>
<div class="card">
  <div class="step" id="tenant-step">
    <h2>2. Provision the Owner workspace</h2>
    <p>Creates one active tenant on the internal Owner plan. It does not create customer entitlements or EF Credit grants.</p>
    <label for="tenant-code">New six-digit Authenticator code</label>
    <input id="tenant-code" type="password" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" minlength="6">
    <button id="tenant-submit" type="button" disabled>Provision Owner workspace</button>
    <div id="tenant-status" class="status" aria-live="polite"></div>
  </div>
</div>
<div class="card">
  <div class="step" id="membership-step">
    <h2>3. Assign the signed-in owner membership</h2>
    <p>The membership target is derived from the verified session on the server; the page does not accept a user ID from the browser.</p>
    <label for="membership-code">New six-digit Authenticator code</label>
    <input id="membership-code" type="password" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" minlength="6">
    <button id="membership-submit" type="button" disabled>Assign Owner membership</button>
    <div id="membership-status" class="status" aria-live="polite"></div>
  </div>
</div>
<p><small>Preview-only. This page does not change Production, DNS, secrets, billing, customer plans, or EF Credits.</small></p>
</main>
<script nonce="${nonce}">
(() => {
  "use strict";
  const ownerUserId = ${ownerUserId};
  const planCode = "owner-1b-monthly";
  const tenantStorageKey = "exportflow.preview.ownerTenant." + ownerUserId;
  let tenantId = sessionStorage.getItem(tenantStorageKey) || "";
  let policyReady = false;
  const byId = (id) => document.getElementById(id);
  const setStatus = (id, message, kind) => {
    const node = byId(id);
    node.textContent = message;
    node.dataset.kind = kind || "";
  };
  const submitProtected = async ({ codeId, buttonId, statusId, path, payload, onSuccess }) => {
    const codeInput = byId(codeId);
    const button = byId(buttonId);
    const code = codeInput.value.trim();
    codeInput.value = "";
    if (!/^[0-9]{6}$/.test(code)) {
      setStatus(statusId, "Enter the current six-digit Authenticator code.", "error");
      return;
    }
    button.disabled = true;
    setStatus(statusId, "Verifying and submitting this one operation…", "");
    try {
      const stepResponse = await fetch("/api/v1/admin/step-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code })
      });
      const stepBody = await stepResponse.json().catch(() => ({}));
      if (!stepResponse.ok || stepBody.ok !== true) {
        throw new Error(stepBody?.error?.message || "Authenticator verification failed.");
      }
      const response = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.ok !== true) {
        throw new Error(result?.error?.message || "The administrative operation failed.");
      }
      onSuccess(result.data || {});
    } catch (error) {
      setStatus(statusId, error instanceof Error ? error.message.slice(0, 240) : "The operation failed.", "error");
    } finally {
      codeInput.value = "";
      button.disabled = button.dataset.completed === "true";
    }
  };

  const membershipStorageKey = tenantStorageKey + ".membership";
  if (tenantId) {
    policyReady = true;
    byId("policy-submit").dataset.completed = "true";
    byId("policy-submit").disabled = true;
    byId("tenant-submit").dataset.completed = "true";
    byId("tenant-submit").disabled = true;
    byId("tenant-status").textContent = "Workspace already provisioned in this browser session: " + tenantId;
    byId("tenant-status").dataset.kind = "success";
    if (sessionStorage.getItem(membershipStorageKey) === "true") {
      byId("membership-submit").dataset.completed = "true";
      byId("membership-submit").disabled = true;
      byId("membership-status").textContent = "Owner membership was already assigned in this browser session.";
      byId("membership-status").dataset.kind = "success";
    } else {
      byId("membership-submit").disabled = false;
      byId("membership-status").textContent = "Ready to assign the verified owner membership.";
    }
  }
  byId("policy-submit").addEventListener("click", () => {
    submitProtected({
      codeId: "policy-code",
      buttonId: "policy-submit",
      statusId: "policy-status",
      path: "/api/v1/admin/plan-policies",
      payload: {
        planCode,
        quotaPeriod: "monthly",
        requestLimit: 1000000000,
        policyVersion: "owner-1b-v1",
        status: "active"
      },
      onSuccess: () => {
        byId("policy-submit").dataset.completed = "true";
        policyReady = true;
        byId("tenant-submit").disabled = false;
        setStatus("policy-status", "Owner policy is active in Preview.", "success");
      }
    });
  });
  byId("tenant-submit").addEventListener("click", () => {
    if (!policyReady && !tenantId) {
      setStatus("tenant-status", "Create the Owner plan policy first.", "error");
      return;
    }
    submitProtected({
      codeId: "tenant-code",
      buttonId: "tenant-submit",
      statusId: "tenant-status",
      path: "/api/v1/admin/tenants",
      payload: { planCode },
      onSuccess: (data) => {
        if (typeof data.tenantId !== "string" || !data.tenantId) {
          throw new Error("The API did not return a workspace ID.");
        }
        tenantId = data.tenantId;
        sessionStorage.setItem(tenantStorageKey, tenantId);
        byId("tenant-submit").dataset.completed = "true";
        byId("membership-submit").disabled = false;
        setStatus("tenant-status", "Workspace provisioned: " + tenantId, "success");
      }
    });
  });
  byId("membership-submit").addEventListener("click", () => {
    if (!tenantId) {
      setStatus("membership-status", "Provision the workspace first.", "error");
      return;
    }
    submitProtected({
      codeId: "membership-code",
      buttonId: "membership-submit",
      statusId: "membership-status",
      path: "/api/v1/admin/tenants/" + encodeURIComponent(tenantId) + "/memberships",
      payload: { userId: ownerUserId, role: "owner" },
      onSuccess: (data) => {
        sessionStorage.setItem(membershipStorageKey, "true");
        byId("membership-submit").dataset.completed = "true";
        setStatus("membership-status", "Owner membership is active for workspace " + data.tenantId + ".", "success");
        byId("membership-submit").disabled = true;
      }
    });
  });
})();
</script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, private",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "strict-transport-security": "max-age=63072000",
      "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; connect-src 'self'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'",
    },
  });
}
