import { DOMParser } from "linkedom/worker";
import { SaxesParser } from "saxes";

export const XML_DOCUMENT_LIMITS = Object.freeze({
  maxInputBytes: 1_048_576,
  maxNodes: 50_000,
  maxDepth: 32,
  maxOutputBytes: 262_144,
});

export class XmlDocumentParserError extends Error {
  constructor(code, message, httpStatus = 422) {
    super(message);
    this.name = "XmlDocumentParserError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function byteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}

function appendChildValue(target, key, value) {
  if (!Object.hasOwn(target, key)) {
    target[key] = value;
  } else if (Array.isArray(target[key])) {
    target[key].push(value);
  } else {
    target[key] = [target[key], value];
  }
}

function validateWellFormedXml(xml) {
  let parseError = null;
  let hasDoctype = false;
  let nodeCount = 0;
  let depth = 0;
  let nodeLimitExceeded = false;
  let depthLimitExceeded = false;

  const parser = new SaxesParser({ xmlns: true, position: false });
  parser.on("error", error => {
    if (!parseError) parseError = error;
  });
  parser.on("doctype", () => {
    hasDoctype = true;
  });
  parser.on("opentag", () => {
    nodeCount += 1;
    depth += 1;
    if (nodeCount > XML_DOCUMENT_LIMITS.maxNodes) nodeLimitExceeded = true;
    if (depth > XML_DOCUMENT_LIMITS.maxDepth) depthLimitExceeded = true;
  });
  parser.on("closetag", () => {
    depth = Math.max(0, depth - 1);
  });

  try {
    parser.write(xml).close();
  } catch {
    throw new XmlDocumentParserError(
      "XML_INVALID_DOCUMENT",
      "XML document is not well-formed or has invalid namespace bindings.",
      422,
    );
  }

  if (hasDoctype) {
    throw new XmlDocumentParserError(
      "XML_DTD_UNSUPPORTED",
      "XML DTD and entity declarations are not supported.",
      422,
    );
  }
  if (parseError) {
    throw new XmlDocumentParserError(
      "XML_INVALID_DOCUMENT",
      "XML document is not well-formed or has invalid namespace bindings.",
      422,
    );
  }
  if (depthLimitExceeded) {
    throw new XmlDocumentParserError(
      "XML_DEPTH_LIMIT",
      "XML document exceeds the configured nesting depth.",
      413,
    );
  }
  if (nodeLimitExceeded) {
    throw new XmlDocumentParserError(
      "XML_NODE_LIMIT",
      "XML document exceeds the configured node limit.",
      413,
    );
  }

  return nodeCount;
}

function elementValue(element, state, depth) {
  if (depth > XML_DOCUMENT_LIMITS.maxDepth) {
    throw new XmlDocumentParserError("XML_DEPTH_LIMIT", "XML nesting exceeds the configured depth limit.", 413);
  }
  state.nodes += 1;
  if (state.nodes > XML_DOCUMENT_LIMITS.maxNodes) {
    throw new XmlDocumentParserError("XML_NODE_LIMIT", "XML document exceeds the configured node limit.", 413);
  }

  const output = {};
  for (const attribute of Array.from(element.attributes || [])) {
    const key = "@_" + attribute.name;
    if (!["__proto__", "prototype", "constructor"].includes(attribute.name)) {
      output[key] = String(attribute.value);
    }
  }

  let text = "";
  for (const child of Array.from(element.childNodes || [])) {
    if (child.nodeType === 1) {
      const key = String(child.nodeName || child.tagName || "");
      if (!key || ["__proto__", "prototype", "constructor"].includes(key)) continue;
      appendChildValue(output, key, elementValue(child, state, depth + 1));
    } else if (child.nodeType === 3 || child.nodeType === 4) {
      text += child.nodeValue || "";
    }
  }

  const normalizedText = text.trim();
  if (normalizedText) {
    if (Object.keys(output).length) output["#text"] = normalizedText;
    else return normalizedText;
  }
  return output;
}

export function parseXmlDocument(xml, options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new XmlDocumentParserError("XML_INVALID_OPTIONS", "XML parser options must be an object.", 400);
  }
  if (typeof xml !== "string" || xml.length === 0) {
    throw new XmlDocumentParserError("XML_INVALID_DOCUMENT", "XML input must be a non-empty string.", 422);
  }
  const inputBytes = byteLength(xml);
  if (inputBytes > XML_DOCUMENT_LIMITS.maxInputBytes) {
    throw new XmlDocumentParserError("XML_INPUT_TOO_LARGE", "XML document exceeds the 1 MiB input limit.", 413);
  }
  const validatedNodeCount = validateWellFormedXml(xml);

  let document;
  try {
    document = new DOMParser().parseFromString(xml, "application/xml");
  } catch {
    throw new XmlDocumentParserError("XML_INVALID_DOCUMENT", "XML document is malformed or could not be parsed.", 422);
  }
  const root = document?.documentElement;
  if (!root || String(root.nodeName || "").toLowerCase() === "parsererror" ||
      document.querySelector?.("parsererror")) {
    throw new XmlDocumentParserError("XML_INVALID_DOCUMENT", "XML document is malformed or missing a root element.", 422);
  }

  const state = { nodes: 0 };
  const converted = elementValue(root, state, 1);
  const result = {
    document: { [root.nodeName]: converted },
    rootName: String(root.nodeName),
    nodeCount: validatedNodeCount,
    inputBytes,
  };
  if (byteLength(JSON.stringify(result.document)) > XML_DOCUMENT_LIMITS.maxOutputBytes) {
    throw new XmlDocumentParserError("XML_OUTPUT_TOO_LARGE", "Parsed XML structure exceeds the 256 KiB output limit.", 413);
  }
  return result;
}
