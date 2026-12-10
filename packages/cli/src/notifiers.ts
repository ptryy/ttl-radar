// Sends an alert to a webhook or to Telegram. Both are outside the user's machine, so every call has a
// timeout, refuses redirects and reports only a status code and a short sanitized part of the answer.
// Error text never carries the request URL: a webhook URL or a bot token in it would be a secret.
import type { AlertPayload } from "@ttl-radar/core";

export const ALERT_TIMEOUT_MS = 10_000;
export const TELEGRAM_TOKEN_VAR = "TTL_RADAR_TELEGRAM_BOT_TOKEN";
export const TELEGRAM_CHAT_VAR = "TTL_RADAR_TELEGRAM_CHAT_ID";
const ANSWER_SNIPPET_CHARS = 256;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Loose shapes: digits, a colon, then the secret part. Enough to catch a typo without a network call.
const TOKEN_SHAPE = /^\d+:[A-Za-z0-9_-]+$/;
const CHAT_SHAPE = /^(-?\d+|@[A-Za-z0-9_]{3,})$/;

export class NotifyError extends Error {
  override name = "NotifyError";
}

/** https only. Plain http is allowed for localhost and 127.0.0.1, which is how a webhook is tested. */
export function checkWebhookUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NotifyError("the webhook URL is not a valid URL");
  }
  const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !local) {
    throw new NotifyError("the webhook URL must use https (http is allowed only for localhost and 127.0.0.1)");
  }
  if (url.username !== "" || url.password !== "") {
    throw new NotifyError("the webhook URL must not contain a user name or password");
  }
  return url;
}

export interface TelegramConfig {
  token: string;
  chatId: string;
}

/** Reads the bot token and chat id from the environment. Neither value is ever put in a message. */
export function readTelegramConfig(env: Record<string, string | undefined>): TelegramConfig {
  const token = env[TELEGRAM_TOKEN_VAR]?.trim();
  const chatId = env[TELEGRAM_CHAT_VAR]?.trim();
  if (!token) throw new NotifyError(`--telegram needs the ${TELEGRAM_TOKEN_VAR} environment variable`);
  if (!chatId) throw new NotifyError(`--telegram needs the ${TELEGRAM_CHAT_VAR} environment variable`);
  if (!TOKEN_SHAPE.test(token)) throw new NotifyError(`${TELEGRAM_TOKEN_VAR} does not look like a bot token (digits, a colon, then letters and digits)`);
  if (!CHAT_SHAPE.test(chatId)) throw new NotifyError(`${TELEGRAM_CHAT_VAR} must be a number or an @channel name`);
  return { token, chatId };
}

/** Removes the token, as typed and as it would appear in a URL, from any text. */
export function tokenRedactor(token: string): (text: string) => string {
  const forms = [...new Set([token, encodeURIComponent(token)])];
  return (text) => forms.reduce((out, f) => out.split(f).join("[redacted]"), text);
}

/** The token is removed from the whole answer first, so a cut can never leave the start of it. */
async function answerSnippet(res: Response, redact: (text: string) => string): Promise<string> {
  try {
    const text = redact(await res.text()).replace(/\s+/g, " ").trim();
    return text === "" ? "" : `: ${text.slice(0, ANSWER_SNIPPET_CHARS)}`;
  } catch {
    return "";
  }
}

async function postJson(url: string, body: unknown, what: string, fetchImpl: typeof fetch, timeoutMs: number, redact: (text: string) => string = (t) => t): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      throw new NotifyError(controller.signal.aborted ? `${what} request timed out` : `${what} request failed`);
    }
    if (!res.ok) throw new NotifyError(`${what} answered HTTP ${res.status}${await answerSnippet(res, redact)}`);
    await res.body?.cancel();
  } finally {
    clearTimeout(timer);
  }
}

export function sendWebhook(url: URL, payload: AlertPayload, fetchImpl: typeof fetch, timeoutMs = ALERT_TIMEOUT_MS): Promise<void> {
  return postJson(url.toString(), payload, "webhook", fetchImpl, timeoutMs);
}

export function sendTelegram(config: TelegramConfig, text: string, fetchImpl: typeof fetch, timeoutMs = ALERT_TIMEOUT_MS): Promise<void> {
  return postJson(`https://api.telegram.org/bot${config.token}/sendMessage`, { chat_id: config.chatId, text }, "Telegram", fetchImpl, timeoutMs, tokenRedactor(config.token));
}
