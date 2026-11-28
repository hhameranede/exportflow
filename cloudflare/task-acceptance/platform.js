import { createWorker, TenantBurstRateLimiter } from "../../src/index.js";

export { TenantBurstRateLimiter };

function encodePdfObjects(objects) {
  let output = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(output.length);
    output += (index + 1) + " 0 obj\n" + objects[index] + "\nendobj\n";
  }
  const xrefOffset = output.length;
  output += "xref\n0 " + (objects.length + 1) + "\n";
  output += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    output += String(offset).padStart(10, "0") + " 00000 n \n";
  }
  output += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\n";
  output += "startxref\n" + xrefOffset + "\n%%EOF\n";
  return new TextEncoder().encode(output);
}

function escapePdfText(value) {
  return String(value)
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function createSyntheticPdf(pages) {
  const pageIds = pages.map((_, index) => 3 + index * 2);
  const fontId = 3 + pages.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + pageIds.map((id) => id + " 0 R").join(" ") + "] /Count " + pages.length + " >>",
  ];
  for (let index = 0; index < pages.length; index += 1) {
    const pageId = pageIds[index];
    const contentId = pageId + 1;
    const text = String(pages[index]);
    const textLines = [];
    for (let offset = 0; offset < text.length; offset += 60) textLines.push(text.slice(offset, offset + 60));
    if (textLines.length === 0) textLines.push("");
    const pageHeight = Math.max(792, 144 + textLines.length * 8);
    const operators = textLines.map((line, lineIndex) =>
      (lineIndex === 0 ? "" : "0 -8 Td\n") + "(" + escapePdfText(line) + ") Tj"
    );
    const stream = "BT\n/F1 6 Tf\n72 " + (pageHeight - 72) + " Td\n" + operators.join("\n") + "\nET\n";
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 " + pageHeight +
      "] /Resources << /Font << /F1 " + fontId + " 0 R >> >> /Contents " + contentId + " 0 R >>"
    );
    objects.push("<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream");
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  return encodePdfObjects(objects);
}

function createImageOnlyPdf() {
  const content = "q\n100 0 0 100 72 700 cm\n/Im0 Do\nQ\n";
  const imageData = "FF>";
  return encodePdfObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + content.length + " >>\nstream\n" + content + "endstream",
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length " +
      imageData.length + " >>\nstream\n" + imageData + "\nendstream",
  ]);
}

const PDF_FIXTURE_TEXT = "ExportFlow live PDF Acceptance fixture: bounded text and source provenance verified.";
const validPdf = createSyntheticPdf([PDF_FIXTURE_TEXT]);
const PDF_FIXTURES = new Map([
  ["text", { bytes: validPdf, contentType: "application/pdf" }],
  ["blank", { bytes: createSyntheticPdf([""]), contentType: "application/pdf" }],
  ["image-only", { bytes: createImageOnlyPdf(), contentType: "application/pdf" }],
  ["invalid", { bytes: new TextEncoder().encode("not a PDF document"), contentType: "application/pdf" }],
  ["oversized", (() => {
    const bytes = new Uint8Array(1_048_577);
    bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    bytes.fill(0x20, 5);
    return { bytes, contentType: "application/pdf" };
  })()],
  ["page-limit", { bytes: createSyntheticPdf(Array.from({ length: 11 }, (_, index) => "Acceptance page " + (index + 1))), contentType: "application/pdf" }],
  ["wrong-mime", { bytes: validPdf, contentType: "text/plain" }],
]);

function handlePdfFixture(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/__acceptance/pdf-fixture/")) return null;
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
  }
  if (!env?.EXPORTFLOW_ACCEPTANCE_RUN ||
      url.searchParams.get("run") !== env.EXPORTFLOW_ACCEPTANCE_RUN) {
    return new Response("Not found", { status: 404 });
  }

  const match = /^\/__acceptance\/pdf-fixture\/(text|blank|image-only|invalid|oversized|page-limit|wrong-mime|redirect)\.pdf$/.exec(url.pathname);
  if (!match) return new Response("Not found", { status: 404 });
  if (match[1] === "redirect") {
    const target = new URL("/__acceptance/pdf-fixture/text.pdf", url);
    target.searchParams.set("run", env.EXPORTFLOW_ACCEPTANCE_RUN);
    return Response.redirect(target.href, 302);
  }

  const fixture = PDF_FIXTURES.get(match[1]);
  if (!fixture) return new Response("Not found", { status: 404 });
  return new Response(fixture.bytes, {
    status: 200,
    headers: {
      "content-type": fixture.contentType,
      "content-length": String(fixture.bytes.byteLength),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

const taskWorker = createWorker({
  tenantBurstLimit: 100,
  tenantBurstWindowMs: 60_000,
  acceptanceNetworkProbe: true,
  acceptanceDnsRebindingProbe: true,
});

export default {
  async fetch(request, env, ctx) {
    const fixture = handlePdfFixture(request, env);
    if (fixture) return fixture;
    return taskWorker.fetch(request, env, ctx);
  },
};
