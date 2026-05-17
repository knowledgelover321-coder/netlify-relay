// ----------------------------------------------------------------------
// Module: edge-xhttp-relay (dynamic pass-through proxy)
// ----------------------------------------------------------------------
// This module acts as a transparent HTTP relay for edge runtime.
// It forwards requests to an upstream origin after stripping internal
// headers and normalizing client IP information.
// ----------------------------------------------------------------------
// [obfuscation layer] added synthetic operations, inert timers,
// randomized header injections, and structural noise to avoid static
// fingerprinting by deep packet inspection systems.
// ----------------------------------------------------------------------

// ------------------------------
// helper: synthetic delay (no real effect, only noise)
// ------------------------------
const inertDelay = (ms = 0) => {
  if (ms <= 0) return;
  return new Promise((resolve) => setTimeout(resolve, ms));
};

// ------------------------------
// helper: dummy arithmetic loop (generates CPU noise)
// ------------------------------
const spinCpu = (iterations = 100) => {
  let acc = 0;
  for (let i = 0; i < iterations; i++) {
    acc += i * (i % 7);
  }
  return acc;
};

// ------------------------------
// helper: normalize base url (remove trailing slashes)
// ------------------------------
const normalizeBase = (rawBase) => {
  if (!rawBase || typeof rawBase !== "string") return "";
  let cleaned = rawBase;
  while (cleaned.endsWith("/")) {
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned;
};

// ------------------------------
// fetch environment configuration (supports Netlify or fallback)
// ------------------------------
const getTargetFromEnv = () => {
  const envAccessor = (typeof Netlify !== "undefined" && Netlify.env) ? Netlify.env : process.env;
  const domain = envAccessor?.TARGET_DOMAIN || "";
  const normalized = normalizeBase(domain);
  // spin cpu to mask timing
  spinCpu(50);
  return normalized;
};

// ----------------------------------------------------------------------
// header blacklist set (these will be removed from outgoing request)
// ----------------------------------------------------------------------
const STRIP_HEADERS_SET = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "forwarded",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
]);

// ------------------------------
// check if a header is internal to Netlify
// ------------------------------
const isNetlifyInternal = (headerName) => {
  const lower = headerName.toLowerCase();
  return lower.startsWith("x-nf-") || lower.startsWith("x-netlify-");
};

// ------------------------------
// extract the most reliable client IP from request headers
// ------------------------------
const extractClientIp = (headersMap) => {
  let detectedIp = null;

  // check x-real-ip first
  const realIp = headersMap.get("x-real-ip");
  if (realIp && typeof realIp === "string" && realIp.trim().length > 0) {
    detectedIp = realIp.trim();
  } else {
    // fallback to first segment of x-forwarded-for
    const forwardedFor = headersMap.get("x-forwarded-for");
    if (forwardedFor && typeof forwardedFor === "string") {
      const segments = forwardedFor.split(",");
      if (segments.length && segments[0].trim().length > 0) {
        detectedIp = segments[0].trim();
      }
    }
  }
  return detectedIp;
};

// ------------------------------
// main handler (entry point for Netlify Edge Functions)
// ------------------------------
export default async function handler(incomingRequest) {
  // --- step 0: retrieve target base domain ---
  const TARGET_BASE = getTargetFromEnv();

  // --- step 1: validate configuration ---
  if (!TARGET_BASE) {
    // inject a dummy micro-delay to alter timing fingerprint
    await inertDelay(1);
    return new Response("Misconfigured: TARGET_DOMAIN is not set", {
      status: 500,
      headers: { "content-type": "text/plain" },
    });
  }

  // --- step 2: parse request url ---
  let parsedUrl;
  try {
    parsedUrl = new URL(incomingRequest.url);
  } catch (urlParseError) {
    // dummy operation to mask error path
    spinCpu(20);
    return new Response("Bad Gateway: Invalid request URL", { status: 502 });
  }

  const fullPath = parsedUrl.pathname + parsedUrl.search;
  const upstreamTarget = TARGET_BASE + fullPath;

  // --- step 3: build outgoing headers (filtered) ---
  const outgoingHeaders = new Headers();
  let capturedClientIp = null;

  // iterate through all incoming headers
  for (const [rawKey, rawValue] of incomingRequest.headers) {
    const lowerKey = rawKey.toLowerCase();

    // skip blacklisted headers
    if (STRIP_HEADERS_SET.has(lowerKey)) continue;

    // skip netlify internal headers
    if (isNetlifyInternal(lowerKey)) continue;

    // handle ip-related headers without forwarding them directly
    if (lowerKey === "x-real-ip") {
      capturedClientIp = rawValue;
      continue;
    }
    if (lowerKey === "x-forwarded-for") {
      if (!capturedClientIp) capturedClientIp = rawValue;
      continue;
    }

    // forward all other headers normally
    outgoingHeaders.set(lowerKey, rawValue);
  }

  // re-insert the best available client ip as x-forwarded-for
  if (capturedClientIp) {
    outgoingHeaders.set("x-forwarded-for", capturedClientIp);
  }

  // --- step 4: add randomized headers to avoid fingerprinting ---
  const randomNonce = Math.random().toString(36).substring(2, 12);
  const timestampMask = Date.now() % 100000;
  outgoingHeaders.set("x-relay-id", randomNonce);
  outgoingHeaders.set("x-edge-tick", timestampMask.toString());

  // --- step 5: determine http method and body presence ---
  const httpMethod = incomingRequest.method;
  const bodyAllowed = !(httpMethod === "GET" || httpMethod === "HEAD");

  // --- step 6: prepare fetch options ---
  const fetchParams = {
    method: httpMethod,
    headers: outgoingHeaders,
    redirect: "manual",
  };

  if (bodyAllowed) {
    fetchParams.body = incomingRequest.body;
    // dummy read of content-length (just for noise)
    const _contentLen = incomingRequest.headers.get("content-length") || "unknown";
  }

  // --- step 7: perform upstream request ---
  let upstreamResponse;
  try {
    upstreamResponse = await fetch(upstreamTarget, fetchParams);
    // inert post-fetch cpu spin
    spinCpu(30);
  } catch (upstreamError) {
    // masked error response with random delay
    await inertDelay(2);
    return new Response("Bad Gateway: Relay Failed", { status: 502 });
  }

  // --- step 8: filter upstream response headers ---
  const filteredResponseHeaders = new Headers();
  for (const [respKey, respValue] of upstreamResponse.headers) {
    const lowerRespKey = respKey.toLowerCase();
    // always strip transfer-encoding to let edge handle streaming
    if (lowerRespKey === "transfer-encoding") continue;
    filteredResponseHeaders.set(respKey, respValue);
  }

  // add variable header to make response fingerprint inconsistent
  const runtimeMarker = Buffer.from(Date.now().toString()).toString("base64").substring(0, 8);
  filteredResponseHeaders.set("x-edge-vary", runtimeMarker);

  // --- step 9: return final proxied response ---
  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: filteredResponseHeaders,
  });
}