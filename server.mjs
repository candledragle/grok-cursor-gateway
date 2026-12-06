import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { Readable } from "node:stream";

const HOST = process.env.GROK_GATEWAY_HOST || "127.0.0.1";
const PORT = Number(process.env.GROK_GATEWAY_PORT || 8788);
const UPSTREAM_BASE = (process.env.GROK_UPSTREAM_BASE || "https://cli-chat-proxy.grok.com/v1").replace(/\/$/, "");
const HOME = os.homedir();
const AUTH_PATH = process.env.GROK_AUTH_PATH || path.join(HOME, ".grok", "auth.json");
const GROK_EXE = process.env.GROK_EXE_PATH || path.join(HOME, ".grok", "bin", process.platform === "win32" ? "grok.exe" : "grok");
const CLIENT_VERSION = process.env.GROK_CLIENT_VERSION || "1.0.100";

const MODEL_ALIASES = {
  "grok-4.7": { upstreamModel: "grok-4.7", effort: null },
  "grok-4.7-low": { upstreamModel: "grok-4.7", effort: "low" },
  "grok-4.7-medium": { upstreamModel: "grok-4.7", effort: "medium" },
  "grok-4.7-high": { upstreamModel: "grok-4.7", effort: "high" },
  "grok-4.7-xhigh": { upstreamModel: "grok-4.7", effort: "xhigh" },
};

let refreshPromise = null;

function readAuthEntry() {
  const parsed = JSON.parse(fs.readFileSync(AUTH_PATH, "utf8"));
  const entry = Object.values(parsed).find((item) => item && typeof item === "object" && item.key);
  if (!entry) throw new Error(`No usable credential in ${AUTH_PATH}`);
  return entry;
}

function isExpiringSoon(entry, skewMs = 60_000) {
  const exp = Date.parse(entry?.expires_at || "");
  return Number.isFinite(exp) && Date.now() + skewMs >= exp;
}

function refreshAuthViaCli() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = new Promise((resolve, reject) => {
    execFile(GROK_EXE, ["models"], { timeout: 20_000, windowsHide: true }, (err, _stdout, stderr) => {
      refreshPromise = null;
      if (err) {
        reject(new Error(`grok models refresh failed: ${err.message} ${stderr || ""}`.trim()));
        return;
      }
      try {
        resolve(readAuthEntry());
      } catch (readErr) {
        reject(readErr);
      }
    });
  });
  return refreshPromise;
}

async function getAuthEntry(forceRefresh = false) {
  let entry = readAuthEntry();
  if (forceRefresh || isExpiringSoon(entry)) entry = await refreshAuthViaCli();
  return entry;
}

function buildUpstreamHeaders(entry) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${entry.key}`,
    "x-xai-token-auth": "xai-grok-cli",
    "x-grok-client-version": CLIENT_VERSION,
    "x-grok-client-mode": "headless",
    "user-agent": `grok-shell/${CLIENT_VERSION}`,
  };
  if (entry.user_id) headers["x-userid"] = entry.user_id;
  if (entry.email) headers["x-email"] = entry.email;
  return headers;
}

function normalizeResponsesBody(body) {
  const out = { ...body };
  const requestedModel = typeof out.model === "string" ? out.model : "grok-4.7";
  const alias = MODEL_ALIASES[requestedModel];
  if (alias) {
    out.model = alias.upstreamModel;
    if (alias.effort) {
      const reasoning = out.reasoning && typeof out.reasoning === "object" ? out.reasoning : {};
      out.reasoning = { ...reasoning, effort: alias.effort };
    }
  }
  if (!Array.isArray(out.tools) || out.tools.length === 0) {
    delete out.tool_choice;
    delete out.parallel_tool_calls;
  }
  return out;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function forwardResponses(req, res) {
  let parsed;
  try {
    parsed = JSON.parse((await readRequestBody(req)) || "{}");
  } catch {
    sendJson(res, 400, { error: { message: "Invalid JSON request body" } });
    return;
  }

  const upstreamPayload = JSON.stringify(normalizeResponsesBody(parsed));
  let entry = await getAuthEntry(false);
  let upstreamRes = await fetch(`${UPSTREAM_BASE}/responses`, {
    method: "POST",
    headers: buildUpstreamHeaders(entry),
    body: upstreamPayload,
  });

  if (upstreamRes.status === 401) {
    await upstreamRes.arrayBuffer().catch(() => {});
    entry = await getAuthEntry(true);
    upstreamRes = await fetch(`${UPSTREAM_BASE}/responses`, {
      method: "POST",
      headers: buildUpstreamHeaders(entry),
      body: upstreamPayload,
    });
  }

  const resHeaders = {};
  const contentType = upstreamRes.headers.get("content-type");
  if (contentType) resHeaders["Content-Type"] = contentType;
  const cacheControl = upstreamRes.headers.get("cache-control");
  if (cacheControl) resHeaders["Cache-Control"] = cacheControl;
  res.writeHead(upstreamRes.status, resHeaders);
  if (!upstreamRes.body) {
    res.end();
    return;
  }
  Readable.fromWeb(upstreamRes.body).pipe(res);
}

function handleModels(_req, res) {
  const now = Math.floor(Date.now() / 1000);
  sendJson(res, 200, {
    object: "list",
    data: Object.keys(MODEL_ALIASES).map((id) => ({
      id,
      object: "model",
      created: now,
      owned_by: "xAI",
    })),
  });
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  try {
    if (req.method === "GET" && (urlPath === "/" || urlPath === "/health")) {
      sendJson(res, 200, { ok: true, service: "grok-cursor-gateway", host: HOST, port: PORT });
      return;
    }
    if (req.method === "GET" && (urlPath === "/v1/models" || urlPath === "/models")) {
      handleModels(req, res);
      return;
    }
    if (req.method === "POST" && (urlPath === "/v1/responses" || urlPath === "/responses")) {
      await forwardResponses(req, res);
      return;
    }
    sendJson(res, 404, { error: { message: `Not found: ${req.method} ${urlPath}` } });
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 502, { error: { message: err instanceof Error ? err.message : String(err) } });
    } else {
      res.destroy();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`grok-cursor-gateway listening on http://${HOST}:${PORT}`);
});
