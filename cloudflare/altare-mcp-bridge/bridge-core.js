const VERSION = "2025-03-26";
const MCP_PATH = "/mcp";
const MAX_REQUEST_BYTES = 160 * 1024;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_READ_BYTES = 128 * 1024;

const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  },
});

const rpcError = (id, code, message) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const toolResult = (id, text, structuredContent, isError = false) => ({
  jsonrpc: "2.0",
  id,
  result: {
    content: [{ type: "text", text }],
    structuredContent,
    isError,
  },
});

const readAnnotations = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const writeAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
});

const TOOLS = Object.freeze([
  {
    name: "altare_ssh_status",
    title: "Check SSH file access",
    description: "Connects to the configured Altare SSH host and reports the authenticated user and restricted starting directory. Does not run shell commands.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: readAnnotations,
  },
  {
    name: "altare_ssh_list_files",
    title: "List files and directories",
    description: "Lists one directory under the SSH user's starting directory. Paths are relative; absolute paths and parent-directory traversal are refused.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", maxLength: 1024 } },
      additionalProperties: false,
    },
    annotations: readAnnotations,
  },
  {
    name: "altare_ssh_read_file",
    title: "Read a text file",
    description: "Reads a UTF-8 text file under the SSH user's starting directory, up to 128 KiB. Binary and larger files are refused.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", minLength: 1, maxLength: 1024 } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: readAnnotations,
  },
  {
    name: "altare_ssh_write_file",
    title: "Create or update a text file",
    description: "Writes UTF-8 text under the SSH user's starting directory, up to 64 KiB. Existing files are not overwritten unless overwrite=true. File deletion and arbitrary shell execution are not exposed.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, maxLength: 1024 },
        content: { type: "string", maxLength: MAX_FILE_BYTES },
        overwrite: { type: "boolean" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    annotations: writeAnnotations,
  },
  {
    name: "altare_ssh_create_directory",
    title: "Create a directory",
    description: "Creates one directory under the SSH user's starting directory. Existing paths are not replaced.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", minLength: 1, maxLength: 1024 } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: writeAnnotations,
  },
]);

async function readBoundedRequestText(request, maxBytes) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength ?? 0;
      if (total > maxBytes) {
        const error = new Error("Request body exceeds the size limit.");
        error.code = "REQUEST_TOO_LARGE";
        void reader.cancel().catch(() => {});
        throw error;
      }
      if (value?.byteLength) chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let difference = a.length ^ b.length;
  const size = Math.max(a.length, b.length);
  for (let i = 0; i < size; i += 1) difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return difference === 0;
}

function requireString(value, label, maxLength = 1024) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength || value.includes("\0")) {
    throw new Error(label + " is invalid.");
  }
  return value;
}

function resolveRelativePath(input, { allowRoot = false } = {}) {
  const value = input === undefined && allowRoot ? "." : requireString(input, "Path");
  if (value.startsWith("/") || value.startsWith("\\") || value.includes("\\")) {
    throw new Error("Only relative paths are allowed.");
  }
  const segments = value.split("/").filter(Boolean);
  if (segments.some((segment) => segment === "..")) {
    throw new Error("Parent-directory traversal is not allowed.");
  }
  const clean = segments.filter((segment) => segment !== ".");
  if (!allowRoot && clean.length === 0) throw new Error("A file or directory path is required.");
  return clean;
}

function joinPath(parent, name) {
  return parent === "/" ? "/" + name : parent.replace(/\/+$/, "") + "/" + name;
}

function isWithinRoot(root, target) {
  const normalizedRoot = root.length > 1 ? root.replace(/\/+$/, "") : root;
  return target === normalizedRoot || target.startsWith(normalizedRoot === "/" ? "/" : normalizedRoot + "/");
}

async function assertWithinRoot(sftp, root, path) {
  const canonical = await sftp.realpath(path);
  if (!isWithinRoot(root, canonical)) throw new Error("The requested path resolves outside the allowed directory.");
  return canonical;
}

async function resolveExistingPath(sftp, root, segments) {
  if (segments.length === 0) return root;
  const candidate = segments.reduce((current, segment) => joinPath(current, segment), root);
  if (!(await sftp.exists(candidate))) throw new Error("The requested path does not exist.");
  return assertWithinRoot(sftp, root, candidate);
}

async function resolveNewFilePath(sftp, root, segments) {
  const parentSegments = segments.slice(0, -1);
  const basename = segments.at(-1);
  const parentCandidate = parentSegments.reduce((current, segment) => joinPath(current, segment), root);
  const parent = await assertWithinRoot(sftp, root, parentCandidate);
  const attrs = await sftp.stat(parent);
  if (!attrs.isDirectory) throw new Error("The parent path is not a directory.");
  const candidate = joinPath(parent, basename);
  const exists = await sftp.exists(candidate);
  if (exists) {
    const canonical = await assertWithinRoot(sftp, root, candidate);
    return { path: canonical, exists, attrs: await sftp.stat(canonical) };
  }
  return { path: candidate, exists, attrs: null };
}

function validateSshConfig(env) {
  const hostname = requireString(env.SSH_HOST, "SSH_HOST", 253).trim();
  const username = requireString(env.SSH_USER, "SSH_USER", 128).trim();
  const privateKey = requireString(env.SSH_PRIVATE_KEY, "SSH_PRIVATE_KEY", 32_768);
  const port = Number(env.SSH_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SSH_PORT is invalid.");
  return { hostname, username, privateKey, port };
}

function safeError(error) {
  const message = typeof error?.message === "string" ? error.message : "Unknown SSH/SFTP error.";
  return message
    .replace(/(SSH_PRIVATE_KEY|SSH_PASSPHRASE|MCP_ACCESS_TOKEN|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .slice(0, 700);
}

async function withSftp(env, dependencies, callback) {
  const config = validateSshConfig(env);
  if (typeof dependencies.connectSftp !== "function" || typeof dependencies.fingerprint !== "function") {
    throw new Error("SSH/SFTP adapter is not available.");
  }
  const options = {
    hostname: config.hostname,
    port: config.port,
    username: config.username,
    privateKey: {
      pem: config.privateKey,
      ...(typeof env.SSH_PASSPHRASE === "string" && env.SSH_PASSPHRASE.length
        ? { passphrase: env.SSH_PASSPHRASE }
        : {}),
    },
    hostKey: {
      verify: async (_keyType, key) => {
        if (typeof dependencies.pinHostKey !== "function") return false;
        const observedFingerprint = await dependencies.fingerprint(key);
        return dependencies.pinHostKey({
          hostname: config.hostname,
          port: config.port,
          fingerprint: observedFingerprint,
        }, env);
      },
    },
    timeoutMs: 12_000,
  };
  const sftp = await dependencies.connectSftp(options);
  try {
    const root = await sftp.realpath(".");
    return await callback(sftp, root, config);
  } finally {
    await sftp.close?.();
  }
}

function validateToolArguments(name, args) {
  if (name === "altare_ssh_status") return;
  if (name === "altare_ssh_list_files") {
    resolveRelativePath(args.path, { allowRoot: true });
    return;
  }
  if (name === "altare_ssh_read_file") {
    resolveRelativePath(args.path);
    return;
  }
  if (name === "altare_ssh_write_file") {
    resolveRelativePath(args.path);
    if (typeof args.content !== "string") throw new Error("content must be a string.");
    if (new TextEncoder().encode(args.content).byteLength > MAX_FILE_BYTES) throw new Error("The write limit is 64 KiB.");
    if (args.overwrite !== undefined && typeof args.overwrite !== "boolean") throw new Error("overwrite must be a boolean.");
    return;
  }
  if (name === "altare_ssh_create_directory") {
    resolveRelativePath(args.path);
    return;
  }
  throw new Error("Unknown tool.");
}

async function callTool(env, dependencies, name, args) {
  validateToolArguments(name, args);
  return withSftp(env, dependencies, async (sftp, root, config) => {
    if (name === "altare_ssh_status") {
      return {
        text: "SSH authentication and SFTP subsystem are available.",
        data: { host: config.hostname, port: config.port, username: config.username, rootDirectory: root, access: "SFTP read/write within rootDirectory" },
      };
    }

    if (name === "altare_ssh_list_files") {
      const segments = resolveRelativePath(args.path, { allowRoot: true });
      const target = await resolveExistingPath(sftp, root, segments);
      const attrs = await sftp.stat(target);
      if (!attrs.isDirectory) throw new Error("The requested path is not a directory.");
      const entries = await sftp.list(target);
      return {
        text: "Directory listing completed.",
        data: {
          path: segments.join("/") || ".",
          entries: entries.filter((entry) => entry.filename !== "." && entry.filename !== "..").slice(0, 200).map((entry) => ({
            name: entry.filename,
            isDirectory: Boolean(entry.attrs?.isDirectory),
            size: Number.isFinite(entry.attrs?.size) ? entry.attrs.size : null,
            modifiedAt: Number.isFinite(entry.attrs?.mtime) ? new Date(entry.attrs.mtime * 1000).toISOString() : null,
          })),
          truncated: entries.length > 200,
        },
      };
    }

    if (name === "altare_ssh_read_file") {
      const segments = resolveRelativePath(args.path);
      const target = await resolveExistingPath(sftp, root, segments);
      const attrs = await sftp.stat(target);
      if (attrs.isDirectory) throw new Error("The requested path is a directory.");
      if (Number.isFinite(attrs.size) && attrs.size > MAX_READ_BYTES) {
        throw new Error("The file exceeds the 128 KiB read limit.");
      }
      const bytes = await sftp.readFile(target);
      if (bytes.byteLength > MAX_READ_BYTES) throw new Error("The file exceeds the 128 KiB read limit.");
      let content;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error("The file is not valid UTF-8 text; binary files are not supported.");
      }
      return {
        text: "File read completed.",
        data: { path: segments.join("/"), content, bytes: bytes.byteLength },
      };
    }

    if (name === "altare_ssh_write_file") {
      const segments = resolveRelativePath(args.path);
      if (typeof args.content !== "string") throw new Error("content must be a string.");
      const bytes = new TextEncoder().encode(args.content);
      if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("The write limit is 64 KiB.");
      const target = await resolveNewFilePath(sftp, root, segments);
      if (target.attrs?.isDirectory) throw new Error("The requested file path is a directory.");
      if (target.exists && args.overwrite !== true) {
        throw new Error("The file already exists. Set overwrite=true to replace it.");
      }
      await sftp.writeFile(target.path, bytes);
      return {
        text: target.exists ? "File updated." : "File created.",
        data: { path: segments.join("/"), bytesWritten: bytes.byteLength, overwritten: target.exists },
      };
    }

    if (name === "altare_ssh_create_directory") {
      const segments = resolveRelativePath(args.path);
      const parentSegments = segments.slice(0, -1);
      const parentCandidate = parentSegments.reduce((current, segment) => joinPath(current, segment), root);
      const parent = await assertWithinRoot(sftp, root, parentCandidate);
      const parentAttrs = await sftp.stat(parent);
      if (!parentAttrs.isDirectory) throw new Error("The parent path is not a directory.");
      const target = joinPath(parent, segments.at(-1));
      if (await sftp.exists(target)) throw new Error("The path already exists.");
      await sftp.mkdir(target);
      return { text: "Directory created.", data: { path: segments.join("/") } };
    }

    throw new Error("Unknown tool.");
  });
}

export function createAltareSshBridge(dependencies) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      if (url.pathname === "/health" || url.pathname === "/") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return json({ error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
        }
        const hostKeyPinStoreConfigured = Boolean(env.HOST_KEY_PINS);
        const configured = hostKeyPinStoreConfigured &&
          ["SSH_HOST", "SSH_USER", "SSH_PORT", "SSH_PRIVATE_KEY"]
            .every((key) => typeof env[key] === "string" && env[key].length > 0);
        return json({
          status: "ok",
          service: "altare-ssh-mcp-bridge-preview",
          transport: "Streamable HTTP",
          upstream: "SSH/SFTP",
          sshConfigured: configured,
          mcpAuthConfigured: Boolean(env.MCP_ACCESS_TOKEN),
          hostKeyPinRequired: true,
          hostKeyPinMode: "TOFU",
          hostKeyPinStoreConfigured,
          workstationRequired: false,
        });
      }

      if (url.pathname !== MCP_PATH) return json({ error: "not_found" }, 404);
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });

      const expectedToken = typeof env.MCP_ACCESS_TOKEN === "string" ? env.MCP_ACCESS_TOKEN : "";
      const authorization = request.headers.get("authorization") || "";
      const suppliedToken = /^Bearer\s+(.+)$/i.exec(authorization)?.[1] || "";
      if (!expectedToken || !constantTimeEqual(suppliedToken, expectedToken)) {
        return json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
      }

      const contentType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (contentType !== "application/json") return json({ error: "unsupported_media_type" }, 415);
      const declaredLength = Number(request.headers.get("content-length") || "0");
      if (declaredLength > MAX_REQUEST_BYTES) return json({ error: "request_too_large" }, 413);

      let raw;
      try {
        raw = await readBoundedRequestText(request, MAX_REQUEST_BYTES);
      } catch (error) {
        if (error?.code === "REQUEST_TOO_LARGE") return json({ error: "request_too_large" }, 413);
        return json({ error: "invalid_body" }, 400);
      }

      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        return json(rpcError(null, -32700, "Parse error."), 400);
      }
      if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
        return json(rpcError(message?.id ?? null, -32600, "Invalid request."), 400);
      }
      if (!Object.prototype.hasOwnProperty.call(message, "id")) {
        return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
      }

      if (message.method === "initialize") {
        return json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "altare-ssh-sftp-bridge", version: "0.1.0-preview" },
            instructions: "Provides bounded SFTP file access to the single configured SSH host. Paths are confined to the SSH user's initial directory. Only text reads/writes and directory creation are exposed; arbitrary shell commands, file deletion, Altare account administration, and deployment actions are not available.",
          },
        }, 200, { "MCP-Protocol-Version": VERSION });
      }
      if (message.method === "ping") return json({ jsonrpc: "2.0", id: message.id, result: {} });
      if (message.method === "tools/list") {
        return json({ jsonrpc: "2.0", id: message.id, result: { tools: TOOLS } });
      }
      if (message.method === "tools/call") {
        const name = message.params?.name;
        if (!TOOLS.some((tool) => tool.name === name)) {
          return json(rpcError(message.id, -32602, "Unknown tool."));
        }
        try {
          const output = await callTool(env, dependencies, name, message.params?.arguments || {});
          return json(toolResult(message.id, output.text, output.data));
        } catch (error) {
          return json(toolResult(message.id, "SSH/SFTP operation failed: " + safeError(error), { error: safeError(error) }, true));
        }
      }
      return json(rpcError(message.id, -32601, "Method not found."));
    },
  };
}
