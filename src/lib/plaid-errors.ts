// Plaid reports failures as an axios error whose message is just the HTTP
// status; the useful part is in the response body.

interface PlaidErrorBody {
  error_code?: string;
  display_message?: string | null;
}

export interface PlaidFailure {
  /** Plaid's error_code, or null when the failure wasn't Plaid's. */
  code: string | null;
  /** Safe to show: never raw exception text. */
  message: string;
}

const MESSAGES: Record<string, string> = {
  ITEM_LOGIN_REQUIRED: "Your bank needs you to sign in again. Use Reconnect to fix it.",
  ITEM_LOCKED: "Your bank locked this login. Unlock it with the bank, then Reconnect.",
  ITEM_NOT_FOUND: "Plaid no longer recognizes this connection. Disconnect it and link the bank again.",
  INVALID_ACCESS_TOKEN: "Plaid no longer recognizes this connection. Disconnect it and link the bank again.",
  INVALID_API_KEYS: "Plaid rejected the client ID or secret. Check them in Settings.",
  INSTITUTION_DOWN: "Your bank isn't responding right now. Moolah will try again later.",
  INSTITUTION_NOT_RESPONDING: "Your bank isn't responding right now. Moolah will try again later.",
  INSTITUTION_NO_LONGER_SUPPORTED: "Plaid no longer supports this bank.",
  RATE_LIMIT_EXCEEDED: "Too many requests to Plaid. Wait a minute and try again.",
  PRODUCT_NOT_READY: "Your bank is still preparing this data. Try again in a few minutes.",
};

export function describePlaidError(e: unknown, fallback = "Couldn't reach your bank. Try again later."): PlaidFailure {
  const body = (e as { response?: { data?: PlaidErrorBody } } | null)?.response?.data;
  const code = typeof body?.error_code === "string" ? body.error_code : null;
  if (!code) return { code: null, message: fallback };
  return { code, message: MESSAGES[code] ?? body?.display_message ?? `${fallback} (${code})` };
}
