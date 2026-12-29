import test from "node:test";
import assert from "node:assert/strict";
import { posix } from "node:path";
import { createAltareSshBridge } from "../cloudflare/altare-mcp-bridge/bridge-core.js";
import { HostKeyPinStore } from "../cloudflare/altare-mcp-bridge/host-key-pin-store.js";

const TOKEN = "test-only-mcp-token";
const FINGERPRINT = "SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BASE_ENV = {
  MCP_ACCESS_TOKEN: TOKEN,
  SSH_HOST: "sandbox.altare.example",
  SSH_PORT: "2222",
  SSH_USER: "deploy",
  SSH_PRIVATE_KEY: "-----BEGIN OPENSSH PRIVATE KEY-----\\ntest\\n-----END OPENSSH PRIVATE KEY-----",
  HOST_KEY_PINS: {},
};

function createFakeSftp() {
  const root = "/home/deploy";
  const files = new Map([
    [root, { directory: true }],
    [root + "/app", { directory: true }],
    [root + "/app/config.txt", { content: "before", directory: false }],
    [root + "/app/escape", { content: "symlink", directory: false }],
  ]);
  const state = { closed: false, writes: 0 };

  function normalize(value) {
    return posix.normalize(value.startsWith("/") ? value : posix.join(root, value));
  }

  const sftp = {
    async realpath(value) {
      const path = normalize(value);
      if (path === root + "/app/escape") return "/etc/passwd";
      if (!files.has(path)) throw new Error("No such file: " + path);
      return path;
    },
    async exists(value) { return files.has(normalize(value)); },
    async stat(value) {
      const entry = files.get(normalize(value));
      if (!entry) throw new Error("No such file");
      return { isDirectory: Boolean(entry.directory), size: entry.directory ? 0 : Buffer.byteLength(entry.content), mtime: 0 };
    },
    async list(value) {
      const folder = normalize(value);
      const prefix = folder === "/" ? "/" : folder + "/";
      const names = new Map();
      for (const path of files.keys()) {
        if (!path.startsWith(prefix) || path === folder) continue;
        const tail = path.slice(prefix.length);
        const first = tail.split("/")[0];
        const childPath = prefix + first;
        if (!names.has(first)) {
          const entry = files.get(childPath);
          names.set(first, { filename: first, attrs: { isDirectory: Boolean(entry?.directory), size: entry?.content ? Buffer.byteLength(entry.content) : 0, mtime: 0 } });
        }
      }
      return [...names.values()];
    },
    async readFile(value) {
      const entry = files.get(normalize(value));
      if (!entry || entry.directory) throw new Error("Not a file");
      return new TextEncoder().encode(entry.content);
    },
    async writeFile(value, data) {
      const path = normalize(value);
      const parent = posix.dirname(path);
      if (!files.get(parent)?.directory) throw new Error("Parent missing");
      files.set(path, { content: typeof data === "string" ? data : new TextDecoder().decode(data), directory: false });
      state.writes += 1;
    },
    async mkdir(value) {
      const path = normalize(value);
      if (files.has(path)) throw new Error("Already exists");
      files.set(path, { directory: true });
    },
    async close() { state.closed = true; },
  };
  return { sftp, files, state, root };
}

function createHarness(overrides = {}) {
  const fake = createFakeSftp();
  const calls = { connected: 0, options: null };
  const bridge = createAltareSshBridge({
    fingerprint: async () => FINGERPRINT,
    pinHostKey: async ({ fingerprint }) => fingerprint === FINGERPRINT && overrides.PIN_ACCEPT !== false,
    connectSftp: async (options) => {
      calls.connected += 1;
      calls.options = options;
      const pinned = await options.hostKey.verify("ssh-ed25519", new Uint8Array([1, 2, 3]));
      if (!pinned) throw new Error("SSH host key rejected.");
      return fake.sftp;
    },
  });
  const env = { ...BASE_ENV, ...overrides };
  const send = (method, params, headers = {}) => bridge.fetch(new Request("https://bridge.example/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + TOKEN,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  }), env);
  const callTool = (name, args = {}) => send("tools/call", { name, arguments: args });
  return { fake, calls, bridge, env, send, callTool };
}

async function toolData(response) {
  const body = await response.json();
  return { body, content: body.result?.content?.[0]?.text, data: body.result?.structuredContent, isError: body.result?.isError };
}

test("MCP endpoint rejects unauthenticated calls", async () => {
  const { bridge, env } = createHarness();
  const response = await bridge.fetch(new Request("https://bridge.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), env);
  assert.equal(response.status, 401);
});

test("health reports configuration without exposing credentials", async () => {
  const { bridge, env } = createHarness();
  const body = await (await bridge.fetch(new Request("https://bridge.example/health"), env)).json();
  assert.equal(body.status, "ok");
  assert.equal(body.sshConfigured, true);
  assert.equal(body.hostKeyPinRequired, true);
  assert.equal(body.hostKeyPinMode, "TOFU");
  assert.equal(body.hostKeyPinStoreConfigured, true);
  assert.equal(JSON.stringify(body).includes(TOKEN), false);
  assert.equal(JSON.stringify(body).includes("BEGIN OPENSSH"), false);
});

test("tools/list exposes bounded SFTP read and write tools only", async () => {
  const { send } = createHarness();
  const body = await (await send("tools/list")).json();
  const names = body.result.tools.map((tool) => tool.name);
  assert.deepEqual(names, [
    "altare_ssh_status", "altare_ssh_list_files", "altare_ssh_read_file",
    "altare_ssh_write_file", "altare_ssh_create_directory",
  ]);
  assert.equal(names.some((name) => /delete|shell|exec|deploy|restart/i.test(name)), false);
});

test("initialize negotiates the supported MCP protocol", async () => {
  const { send } = createHarness();
  const response = await send("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.result.protocolVersion, "2025-03-26");
});

test("status verifies the pinned host and reports the user's starting directory", async () => {
  const { callTool, calls, fake } = createHarness();
  const result = await toolData(await callTool("altare_ssh_status"));
  assert.equal(result.isError, false);
  assert.equal(result.data.rootDirectory, fake.root);
  assert.equal(result.data.username, "deploy");
  assert.equal(calls.options.hostname, "sandbox.altare.example");
  assert.equal(calls.options.port, 2222);
  assert.equal(calls.options.username, "deploy");
  assert.equal(calls.options.hostKey.verify instanceof Function, true);
  assert.equal(fake.state.closed, true);
});

test("lists only entries in the requested directory", async () => {
  const { callTool } = createHarness();
  const result = await toolData(await callTool("altare_ssh_list_files", { path: "app" }));
  assert.equal(result.isError, false);
  assert.deepEqual(result.data.entries.map((entry) => entry.name), ["config.txt", "escape"]);
});

test("reads UTF-8 files within the user's root", async () => {
  const { callTool } = createHarness();
  const result = await toolData(await callTool("altare_ssh_read_file", { path: "app/config.txt" }));
  assert.equal(result.isError, false);
  assert.equal(result.data.content, "before");
  assert.equal(result.data.bytes, 6);
});

test("rejects absolute paths and parent-directory traversal", async () => {
  const { callTool, calls } = createHarness();
  for (const path of ["../etc/passwd", "/etc/passwd", "app/../../etc/passwd", "app\\\\..\\\\secret"]) {
    const result = await toolData(await callTool("altare_ssh_read_file", { path }));
    assert.equal(result.isError, true, path);
  }
  // Invalid paths are rejected before opening an SSH connection.
  assert.equal(calls.connected, 0);
});

test("creates a new file and refuses overwrite unless explicitly requested", async () => {
  const { callTool, fake } = createHarness();
  const created = await toolData(await callTool("altare_ssh_write_file", { path: "app/new.txt", content: "hello" }));
  assert.equal(created.isError, false);
  assert.equal(created.data.overwritten, false);
  assert.equal(fake.files.get(fake.root + "/app/new.txt").content, "hello");
  const refused = await toolData(await callTool("altare_ssh_write_file", { path: "app/new.txt", content: "replace" }));
  assert.equal(refused.isError, true);
  assert.match(refused.content, /overwrite=true/);
  assert.equal(fake.files.get(fake.root + "/app/new.txt").content, "hello");
  const updated = await toolData(await callTool("altare_ssh_write_file", { path: "app/new.txt", content: "updated", overwrite: true }));
  assert.equal(updated.isError, false);
  assert.equal(updated.data.overwritten, true);
  assert.equal(fake.files.get(fake.root + "/app/new.txt").content, "updated");
});

test("creates a directory without replacing an existing path", async () => {
  const { callTool, fake } = createHarness();
  const result = await toolData(await callTool("altare_ssh_create_directory", { path: "app/logs" }));
  assert.equal(result.isError, false);
  assert.equal(fake.files.get(fake.root + "/app/logs").directory, true);
  const duplicate = await toolData(await callTool("altare_ssh_create_directory", { path: "app/logs" }));
  assert.equal(duplicate.isError, true);
});

test("fails closed when the persistent TOFU pin store rejects a changed host key", async () => {
  const { callTool, calls } = createHarness({ PIN_ACCEPT: false });
  const result = await toolData(await callTool("altare_ssh_status"));
  assert.equal(result.isError, true);
  assert.equal(calls.connected, 1);
});

test("rejects symlink targets that resolve outside the user's starting directory", async () => {
  const { callTool } = createHarness();
  const result = await toolData(await callTool("altare_ssh_read_file", { path: "app/escape" }));
  assert.equal(result.isError, true);
  assert.match(result.content, /outside the allowed directory/);
});

test("rejects oversized MCP request bodies before JSON parsing", async () => {
  const { bridge, env } = createHarness();
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "altare_ssh_write_file", arguments: { path: "big.txt", content: "x".repeat(161 * 1024) } },
  });
  const response = await bridge.fetch(new Request("https://bridge.example/mcp", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" },
    body,
  }), env);
  assert.equal(response.status, 413);
});

test("refuses reads larger than the bounded file size", async () => {
  const { callTool, fake } = createHarness();
  fake.files.set(fake.root + "/large.txt", { content: "x".repeat(128 * 1024 + 1), directory: false });
  const result = await toolData(await callTool("altare_ssh_read_file", { path: "large.txt" }));
  assert.equal(result.isError, true);
  assert.match(result.content, /128 KiB/);
});

test("refuses writes larger than 64 KiB", async () => {
  const { callTool, fake } = createHarness();
  const result = await toolData(await callTool("altare_ssh_write_file", { path: "too-large.txt", content: "x".repeat(64 * 1024 + 1) }));
  assert.equal(result.isError, true);
  assert.equal(fake.state.writes, 0);
});


test("TOFU store pins the first key, accepts exact matches, and rejects changes", async () => {
  const values = new Map();
  const storage = {
    transactionSync(callback) { return callback(); },
    kv: {
      get: (key) => values.get(key),
      put: (key, value) => values.set(key, value),
    },
  };
  const store = new HostKeyPinStore({ storage });
  const request = (fingerprint) => store.fetch(new Request("https://pin.internal/pin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fingerprint }),
  }));

  const first = await request(FINGERPRINT);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).status, "pinned");
  const same = await request(FINGERPRINT);
  assert.equal(same.status, 200);
  assert.equal((await same.json()).status, "verified");
  const changed = await request("SHA256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  assert.equal(changed.status, 409);
  assert.equal(values.get("host-key-fingerprint"), FINGERPRINT);
});

test("TOFU store refuses invalid fingerprints and has no reset endpoint", async () => {
  const values = new Map();
  const store = new HostKeyPinStore({
    storage: {
      transactionSync(callback) { return callback(); },
      kv: {
        get: (key) => values.get(key),
        put: (key, value) => values.set(key, value),
      },
    },
  });
  const invalid = await store.fetch(new Request("https://pin.internal/pin", {
    method: "POST",
    body: JSON.stringify({ fingerprint: "not-a-fingerprint" }),
  }));
  assert.equal(invalid.status, 400);
  const reset = await store.fetch(new Request("https://pin.internal/reset", { method: "POST" }));
  assert.equal(reset.status, 404);
});
