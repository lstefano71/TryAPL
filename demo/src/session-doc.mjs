// Versioned, replayable session documents and their URL/JSON codecs. Pure: no DOM access.

export const FORMAT = "tryapl-session";
export const VERSION = 1;
export const FRAGMENT_KEY = "session";
export const CODEC = "v1";
export const LIMITS = {
  fragmentChars: 256 * 1024,
  jsonBytes: 2 * 1024 * 1024,
  steps: 5000,
  sourceChars: 256 * 1024,
  inputs: 1000,
  outputChars: 1024 * 1024,
};
export const SHARE_URL_LIMIT = 8000;

export class SessionDocumentError extends Error {
  constructor(message) {
    super(message);
    this.name = "SessionDocumentError";
  }
}

const fail = (message) => {
  throw new SessionDocumentError(message);
};

export function createDocument({ interpreter = "", seed = null, created = new Date().toISOString() } = {}) {
  return { format: FORMAT, version: VERSION, created, interpreter, settings: { rl: seed }, guestFiles: [], steps: [] };
}

const isString = (value) => typeof value === "string";
// ⎕RL seeds; a step's reseed is applied after it runs (after )CLEAR resets ⎕RL to a random state).
export const isSeed = (value) => Number.isInteger(value) && value > 0 && value < 2 ** 31;
export const newSeed = () => 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % (2 ** 31 - 2));
export const needsReseed = (source) => /^\s*\)clear\b/i.test(source);

export function validateDocument(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) fail("Not a session document.");
  if (doc.format !== FORMAT) fail("Not a TryAPL session document. Old .tryapl workspace files are not supported.");
  if (doc.version !== VERSION) fail(`Unsupported session document version ${JSON.stringify(doc.version)}.`);
  if (!isString(doc.interpreter)) fail("The interpreter version must be a string.");
  const rl = doc.settings?.rl;
  if (rl !== null && rl !== undefined && !isSeed(rl)) fail("The random seed is invalid.");
  if (!Array.isArray(doc.guestFiles) || !doc.guestFiles.every(isString)) fail("The guest file manifest is invalid.");
  if (doc.guestFiles.length) fail(`This session needs guest files the demo cannot supply: ${doc.guestFiles.join(", ")}.`);
  if (!Array.isArray(doc.steps)) fail("The session has no steps.");
  if (doc.steps.length > LIMITS.steps) fail(`The session has more than ${LIMITS.steps} steps.`);
  let outputChars = 0;
  for (const [index, step] of doc.steps.entries()) {
    const where = `Step ${index + 1}`;
    if (!step || typeof step !== "object") fail(`${where} is invalid.`);
    if (!isString(step.source) || !step.source.trim()) fail(`${where} has no source.`);
    if (step.source.length > LIMITS.sourceChars) fail(`${where} source is too long.`);
    if (step.inputs !== undefined && !(Array.isArray(step.inputs) && step.inputs.every(isString) && step.inputs.length <= LIMITS.inputs)) {
      fail(`${where} input replies are invalid.`);
    }
    if (step.output !== undefined && !isString(step.output)) fail(`${where} output is invalid.`);
    if (step.error !== undefined && typeof step.error !== "boolean") fail(`${where} error flag is invalid.`);
    if (step.reseed !== undefined && !isSeed(step.reseed)) fail(`${where} random seed is invalid.`);
    outputChars += step.output?.length ?? 0;
  }
  if (outputChars > LIMITS.outputChars) fail("The captured output is too large.");
  return {
    format: FORMAT, version: VERSION, created: isString(doc.created) ? doc.created : "",
    interpreter: doc.interpreter, settings: { rl: rl ?? null }, guestFiles: [],
    steps: doc.steps.map(({ source, inputs = [], output, error = false, reseed }) => ({
      source, inputs: [...inputs], ...(output === undefined ? {} : { output }), error,
      ...(reseed === undefined ? {} : { reseed }),
    })),
  };
}

export function withoutOutputs(doc) {
  return { ...doc, steps: doc.steps.map(({ output, ...step }) => step) };
}

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) fail("The session link is not valid base64url.");
  let binary;
  try {
    binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
  } catch {
    fail("The session link is not valid base64url.");
  }
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function inflateBounded(bytes, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        fail(`The session expands beyond ${limit} bytes.`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof SessionDocumentError) throw error;
    fail("The session link is corrupt.");
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function parseJson(text) {
  if (new TextEncoder().encode(text).length > LIMITS.jsonBytes) fail("The session file is too large.");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail("The session file is not valid JSON.");
  }
  return validateDocument(value);
}

export function toJson(doc) {
  return JSON.stringify(validateDocument(doc), null, 1);
}

export async function encodeFragment(doc) {
  const json = JSON.stringify(validateDocument(doc));
  return `${FRAGMENT_KEY}=${CODEC}.${toBase64Url(await deflate(new TextEncoder().encode(json)))}`;
}

export async function decodeFragment(hash) {
  const fragment = hash.replace(/^#/, "");
  const prefix = `${FRAGMENT_KEY}=`;
  if (!fragment.startsWith(prefix)) return null;
  if (fragment.length > LIMITS.fragmentChars) fail("The session link is too long.");
  const value = fragment.slice(prefix.length);
  const dot = value.indexOf(".");
  const codec = dot < 0 ? "" : value.slice(0, dot);
  if (codec !== CODEC) fail(`Unsupported session link codec ${JSON.stringify(codec)}.`);
  const bytes = await inflateBounded(fromBase64Url(value.slice(dot + 1)), LIMITS.jsonBytes);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("The session link is not valid UTF-8.");
  }
  return parseJson(text);
}

// Old TryAPL links: ?a=<doubly escaped> (first parameter), ?q=<encoded>, plus the clear and run flags.
export function parseLegacyQuery(search) {
  const query = search.replace(/^\?/, "");
  if (!query) return null;
  const params = new URLSearchParams(query);
  let expression = null;
  if (params.has("a")) {
    const first = query.split("&")[0];
    if (first.startsWith("a=")) expression = unescape(unescape(first.slice(2).replace(/\+/g, " ")));
  } else if (params.has("q")) {
    const value = params.get("q");
    // tryapl.org encodes once more than URLSearchParams decodes; keep literal percent signs that fail to decode.
    try {
      expression = /%[0-9A-Fa-f]{2}/.test(value) ? decodeURIComponent(value) : value;
    } catch {
      expression = value;
    }
  }
  const workspace = params.get("ws") ?? params.get("workspace");
  if (expression === null && workspace === null) return null;
  return { expression, clear: params.has("clear"), run: params.has("run"), workspace };
}

// Encoded twice, because tryapl.org (and parseLegacyQuery) decode q once more than URLSearchParams does.
export function expressionQuery(expression) {
  return `?clear&q=${encodeURIComponent(encodeURIComponent(expression))}`;
}
