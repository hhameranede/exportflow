import { appendFileSync } from "node:fs";

const MODEL = "gemini-3.8-live";
const REPOSITORY_DEFAULT_MODEL = "gemini-2.5-flash-native-audio-preview-12-2025";
const API_ROOT = "https://generativelanguage.googleapis.com/v1beta";
const WS_ENDPOINT =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const SETUP_TIMEOUT_MS = 20_000;
const TURN_TIMEOUT_MS = 25_000;
const MAX_OUTPUT_TOKENS = 64;
const MAX_ESTIMATED_PAID_COST_USD = 0.05;

const apiKey = process.env.GEMINI_API_KEY?.trim();
if (!apiKey) {
  console.error("GEMINI_API_KEY is missing; secret value was not read from logs.");
  process.exit(1);
}
if (apiKey.length > 512) {
  console.error("GEMINI_API_KEY has an unexpected length; refusing to start.");
  process.exit(1);
}

function redact(value) {
  return String(value ?? "").replaceAll(apiKey, "[REDACTED]").slice(0, 500);
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " timed out")), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function writeSummary(markdown) {
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + "\n");
  }
}

function compactUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const details = (rows) =>
    Array.isArray(rows)
      ? rows
          .filter((row) => row && typeof row.modality === "string")
          .map((row) => ({
            modality: row.modality,
            tokenCount: Number.isFinite(row.tokenCount) ? row.tokenCount : null,
          }))
          .slice(0, 8)
      : [];
  return {
    promptTokenCount: Number.isFinite(usage.promptTokenCount) ? usage.promptTokenCount : null,
    responseTokenCount: Number.isFinite(usage.responseTokenCount) ? usage.responseTokenCount : null,
    toolUsePromptTokenCount: Number.isFinite(usage.toolUsePromptTokenCount)
      ? usage.toolUsePromptTokenCount
      : null,
    thoughtsTokenCount: Number.isFinite(usage.thoughtsTokenCount) ? usage.thoughtsTokenCount : null,
    totalTokenCount: Number.isFinite(usage.totalTokenCount) ? usage.totalTokenCount : null,
    promptTokensDetails: details(usage.promptTokensDetails),
    responseTokensDetails: details(usage.responseTokensDetails),
    toolUsePromptTokensDetails: details(usage.toolUsePromptTokensDetails),
  };
}

function estimatePaidTierCost(usage) {
  if (!usage) return null;
  const inputRates = { TEXT: 0.75, AUDIO: 3.0, IMAGE: 1.0, VIDEO: 1.0 };
  const outputRates = { TEXT: 4.5, AUDIO: 12.0, IMAGE: 0, VIDEO: 0 };
  const sum = (rows, rates) =>
    (rows ?? []).reduce((total, row) => {
      const count = Number.isFinite(row.tokenCount) ? row.tokenCount : null;
      const rate = rates[row.modality];
      return count === null || rate === undefined ? total : total + (count * rate) / 1_000_000;
    }, 0);
  const input = sum(usage.promptTokensDetails, inputRates) +
    sum(usage.toolUsePromptTokensDetails, inputRates);
  const output = sum(usage.responseTokensDetails, outputRates);
  const hasDetails =
    usage.promptTokensDetails.length + usage.responseTokensDetails.length +
    usage.toolUsePromptTokensDetails.length > 0;
  return hasDetails ? Number((input + output).toFixed(8)) : null;
}

async function inspectModelCatalog() {
  const response = await fetch(API_ROOT + "/models?pageSize=1000", {
    headers: { "x-goog-api-key": apiKey },
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = redact(body?.error?.message ?? "Model catalog request failed");
    throw new Error("Model catalog HTTP " + response.status + ": " + message);
  }

  const models = Array.isArray(body.models) ? body.models : [];
  const relevant = models
    .filter((model) =>
      /gemini-(?:2\.8|3\.8-live|2\.5-flash-native-audio)/i.test(model.name ?? ""),
    )
    .map((model) => ({
      name: String(model.name ?? "").replace(/^models\//, ""),
      methods: Array.isArray(model.supportedGenerationMethods)
        ? model.supportedGenerationMethods.filter((method) =>
            /bidiGenerateContent/i.test(method),
          )
        : [],
    }))
    .slice(0, 20);

  const live = models.find((model) => {
    const name = String(model.name ?? "").replace(/^models\//, "");
    return name === MODEL &&
      (model.supportedGenerationMethods ?? []).some((method) =>
        /bidiGenerateContent/i.test(method),
      );
  });
  if (!live) {
    throw new Error(
      "The API key's model catalog does not list gemini-3.8-live with bidiGenerateContent.",
    );
  }

  return relevant;
}

function createLiveSession() {
  const socket = new WebSocket(WS_ENDPOINT + "?key=" + encodeURIComponent(apiKey));
  let setupResolve;
  let setupReject;
  let activeTurn = null;

  const setupPromise = new Promise((resolve, reject) => {
    setupResolve = resolve;
    setupReject = reject;
  });

  socket.addEventListener("message", async (event) => {
    try {
      let raw;
      if (typeof event.data === "string") raw = event.data;
      else if (event.data && typeof event.data.text === "function") raw = await event.data.text();
      else raw = String(event.data);
      const message = JSON.parse(raw);

      if (message?.error) {
        const error = new Error(
          "Gemini Live API error: " +
            redact(message.error.message ?? message.error.status ?? "unknown error"),
        );
        setupReject?.(error);
        activeTurn?.reject(error);
        return;
      }

      if (message?.setupComplete) setupResolve?.(message);

      if (!activeTurn) return;

      const content = message.serverContent ?? {};
      const transcript = content.outputTranscription?.text;
      if (typeof transcript === "string" && transcript.trim()) {
        activeTurn.transcript += (activeTurn.transcript ? " " : "") + transcript.trim();
      }

      const grounding = [
        message.groundingMetadata,
        content.groundingMetadata,
        content.modelTurn?.groundingMetadata,
      ].filter(Boolean);

      for (const metadata of grounding) {
        if (Array.isArray(metadata.webSearchQueries)) {
          for (const query of metadata.webSearchQueries) {
            if (typeof query === "string" && query.trim()) activeTurn.searchQueries.add(query.trim());
          }
        }
        if (Array.isArray(metadata.groundingChunks)) {
          for (const chunk of metadata.groundingChunks) {
            const uri = chunk?.web?.uri;
            const title = chunk?.web?.title;
            if (typeof uri === "string") {
              activeTurn.sources.set(uri, {
                url: uri,
                title: typeof title === "string" ? title.slice(0, 180) : "",
              });
            }
          }
        }
      }

      const parts = Array.isArray(content.modelTurn?.parts) ? content.modelTurn.parts : [];
      for (const part of parts) {
        const mimeType = part?.inlineData?.mimeType;
        const data = part?.inlineData?.data;
        if (
          typeof mimeType === "string" &&
          mimeType.toLowerCase().startsWith("audio/") &&
          typeof data === "string"
        ) {
          activeTurn.audioParts += 1;
          activeTurn.audioBase64Chars += data.length;
        }
      }

      const usage = compactUsage(message.usageMetadata);
      if (usage) activeTurn.usage = usage;

      if (content.turnComplete === true) {
        activeTurn.resolve();
        activeTurn = null;
      }
    } catch (error) {
      const failure = new Error("Could not safely parse a Gemini Live event: " + redact(error.message));
      setupReject?.(failure);
      activeTurn?.reject(failure);
    }
  });

  socket.addEventListener("error", () => {
    const error = new Error("Gemini Live WebSocket transport error.");
    setupReject?.(error);
    activeTurn?.reject(error);
  });

  socket.addEventListener("close", (event) => {
    if (!activeTurn) return;
    activeTurn.reject(
      new Error("Gemini Live WebSocket closed before turn completion (code " + event.code + ")."),
    );
  });

  return {
    socket,
    waitForSetup: () => withTimeout(setupPromise, SETUP_TIMEOUT_MS, "Gemini Live setup"),
    beginTurn: () => {
      if (activeTurn) throw new Error("A Live turn is already active.");
      const turn = {
        transcript: "",
        audioParts: 0,
        audioBase64Chars: 0,
        sources: new Map(),
        searchQueries: new Set(),
        usage: null,
      };
      const promise = new Promise((resolve, reject) => {
        turn.resolve = resolve;
        turn.reject = reject;
      });
      activeTurn = turn;
      return {
        turn,
        completed: withTimeout(promise, TURN_TIMEOUT_MS, "Gemini Live turn"),
      };
    },
  };
}

async function runProbe() {
  const startedAt = Date.now();
  const catalog = await inspectModelCatalog();

  const session = createLiveSession();
  let setupCompleted = false;
  let turnResult = null;
  let failure = null;

  try {
    await withTimeout(
      new Promise((resolve, reject) => {
        session.socket.addEventListener("open", resolve, { once: true });
        session.socket.addEventListener(
          "error",
          () => reject(new Error("Could not open Gemini Live WebSocket.")),
          { once: true },
        );
      }),
      SETUP_TIMEOUT_MS,
      "Gemini Live WebSocket open",
    );

    session.socket.send(
      JSON.stringify({
        setup: {
          model: "models/" + MODEL,
          generationConfig: {
            responseModalities: ["AUDIO"],
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            temperature: 0.1,
          },
          outputAudioTranscription: {},
          systemInstruction: {
            parts: [
              {
                text:
                  "You are performing a short ExportFlow Search acceptance test. Use Google Search grounding for factual claims, provide one concise sentence, and do not invent URLs.",
              },
            ],
          },
          tools: [{ googleSearch: {} }],
        },
      }),
    );

    await session.waitForSetup();
    setupCompleted = true;

    const { turn, completed } = session.beginTurn();
    session.socket.send(
      JSON.stringify({
        realtimeInput: {
          text:
            "Use Google Search to find the official Cloudflare Workers Durable Objects documentation. " +
            "In one concise sentence, explain what Durable Objects provide. " +
            "Only rely on grounded search results and return a source from an official Cloudflare domain.",
        },
      }),
    );
    await completed;
    turnResult = turn;
  } catch (error) {
    failure = redact(error?.message ?? error);
  } finally {
    try {
      session.socket.close(1000, "isolated probe complete");
    } catch {}
  }

  if (!turnResult) {
    const report = {
      model: MODEL,
      repositoryDefaultModel: REPOSITORY_DEFAULT_MODEL,
      catalogModels: catalog,
      setupCompleted,
      inference: "FAIL",
      error: failure ?? "No completed turn was received.",
    };
    writeSummary(
      [
        "# Gemini 3.8 Live isolated probe",
        "",
        "- Model: " + MODEL,
        "- API catalog: PASS",
        "- WebSocket setup: " + (setupCompleted ? "PASS" : "FAIL"),
        "- Live turn: FAIL",
        "- Error: " + report.error,
        "- No retries were attempted.",
        "",
        JSON.stringify(report, null, 2),
      ].join("\n"),
    );
    process.exitCode = 1;
    return;
  }

  const sources = [...turnResult.sources.values()];
  const validSources = sources.filter((source) => {
    try {
      const url = new URL(source.url);
      const host = url.hostname.toLowerCase();
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        (host === "cloudflare.com" || host.endsWith(".cloudflare.com"))
      );
    } catch {
      return false;
    }
  });

  const inferencePass = turnResult.transcript.trim().length > 0;
  const audioPass = turnResult.audioParts > 0;
  const groundingPass = validSources.length > 0;
  const estimatedPaidTierUsd = estimatePaidTierCost(turnResult.usage);
  const costEstimateAvailable = estimatedPaidTierUsd !== null;
  const costEstimateWithinApproval =
    estimatedPaidTierUsd !== null &&
    estimatedPaidTierUsd <= MAX_ESTIMATED_PAID_COST_USD;
  const elapsedMs = Date.now() - startedAt;

  const report = {
    model: MODEL,
    repositoryDefaultModel: REPOSITORY_DEFAULT_MODEL,
    catalogModels: catalog,
    setupCompleted,
    inference: inferencePass ? "PASS" : "FAIL",
    audioOutput: audioPass ? "PASS" : "FAIL",
    googleSearchGrounding: groundingPass ? "PASS" : "FAIL",
    transcript: turnResult.transcript.slice(0, 500),
    groundedSources: sources.slice(0, 10),
    validCloudflareSources: validSources.length,
    searchQueryCount: turnResult.searchQueries.size,
    audioPartsDiscarded: turnResult.audioParts,
    audioPayloadBytesDiscardedApprox: Math.floor((turnResult.audioBase64Chars * 3) / 4),
    usage: turnResult.usage,
    estimatedPaidTierUsd,
    costEstimateWithinApproval,
    elapsedMs,
    providerRetries: 0,
  };

  const passed =
    setupCompleted &&
    inferencePass &&
    audioPass &&
    groundingPass &&
    costEstimateAvailable &&
    costEstimateWithinApproval;

  writeSummary(
    [
      "# Gemini 3.8 Live isolated probe",
      "",
      "- Model: " + MODEL,
      "- Repository default model: " + REPOSITORY_DEFAULT_MODEL,
      "- Model catalog: PASS",
      "- Live setup: " + (setupCompleted ? "PASS" : "FAIL"),
      "- Inference transcript: " + report.inference,
      "- Audio output generated and discarded: " + report.audioOutput,
      "- Google Search grounding with official Cloudflare URL: " + report.googleSearchGrounding,
      "- Grounded source count: " + sources.length,
      "- Valid Cloudflare source count: " + validSources.length,
      "- Search query count reported: " + report.searchQueryCount,
      "- Audio payloads discarded before logging: " + report.audioPartsDiscarded,
      "- Estimated paid-tier usage from returned token details: " +
        (costEstimateAvailable ? "$" + estimatedPaidTierUsd.toFixed(6) : "not available"),
      "- $0.05 post-run estimate check: " + (costEstimateWithinApproval ? "PASS" : "FAIL (missing usage metadata or estimate exceeded ceiling)"),
      "- Live session elapsed: " + elapsedMs + " ms",
      "- Provider retries: 0",
      "",
      "## Transcript",
      "",
      report.transcript || "(no transcription returned)",
      "",
      "## Grounded sources",
      "",
      ...sources.slice(0, 10).map((source) =>
        "- " + (source.title || source.url) + " — " + source.url,
      ),
      "",
      "## Sanitized usage receipt",
      "",
      JSON.stringify(turnResult.usage, null, 2),
      "",
      "The paid-tier estimate is post-run and based only on usage details returned by Live. " +
        "It is not a hard pre-generation billing cap. Google documents a 5,000/month shared " +
        "free Search-grounding request allowance; usage beyond it is billed separately.",
      "",
      passed ? "Overall: PASS" : "Overall: FAIL",
    ].join("\n"),
  );

  if (!passed) process.exitCode = 1;
}

runProbe().catch((error) => {
  console.error("Gemini 3.8 Live probe failed: " + redact(error?.message ?? error));
  process.exitCode = 1;
});
