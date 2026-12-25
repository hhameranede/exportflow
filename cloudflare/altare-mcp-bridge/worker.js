import { connect as connectSftp } from "edgeport/sftp";
import { fingerprint } from "edgeport/ssh";
import { createAltareSshBridge } from "./bridge-core.js";
import { HostKeyPinStore } from "./host-key-pin-store.js";

export { HostKeyPinStore };

async function pinHostKey({ hostname, port, fingerprint: observedFingerprint }, env) {
  if (!env.HOST_KEY_PINS || typeof env.HOST_KEY_PINS.idFromName !== "function") return false;
  const id = env.HOST_KEY_PINS.idFromName(`${hostname.toLowerCase()}:${port}`);
  const stub = env.HOST_KEY_PINS.get(id);
  const response = await stub.fetch("https://host-key-pin.internal/pin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fingerprint: observedFingerprint }),
  });
  return response.status === 200;
}

export default createAltareSshBridge({ connectSftp, fingerprint, pinHostKey });
