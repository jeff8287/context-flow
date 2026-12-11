// BizRouter's balance, as the Orca and the Herdr plugin of Context Flow show it. This file is the one both use:
// integrations/sync.mjs copies it into each plugin, so that each plugin's folder stands alone.
// The key is a usage key (sk-br-usage-v1-), which can read billing and nothing else. It goes in one header to one
// address, and is never written into what this returns or throws: a failure says what went wrong in words of its own.
// Plain JavaScript, so that it runs as it is in an Orca worker and under the node a Herdr command finds.

/** GET /billing of BizRouter's usage API (https://bizrouter.ai/docs/usage-api). */
export const BILLING_URL = "https://api.bizrouter.ai/v1/usage/billing";
export const KEY_PREFIX = "sk-br-usage-v1-";

/** The fields /billing answers with: a prepaid organisation is told the credit it holds, a postpaid one what it has
 *  used and has not been billed for yet. Amounts are in won, as decimal strings. */
const PREPAID = "credit_balance_krw";
const POSTPAID = "outstanding_balance_krw";

/** A failure to say on the screen: why, in a few words. Never holds the key. */
export class BalanceError extends Error {}

/** The balance now: the amount in won, whether it is credit held (prepaid) or used and not yet billed (postpaid),
 *  and when it was read. Throws a BalanceError. */
export async function readBalance(key, { timeoutMs = 10_000, url = BILLING_URL } = {}) {
  if (typeof key !== "string" || !key.startsWith(KEY_PREFIX)) throw new BalanceError("사용량 조회 전용 키(" + KEY_PREFIX + ")가 아닙니다");
  let response;
  try {
    response = await fetch(url, { headers: { authorization: "Bearer " + key, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new BalanceError(error?.name === "TimeoutError" ? "BizRouter가 " + Math.round(timeoutMs / 1000) + "초 안에 답하지 않았습니다" : "BizRouter에 닿지 못했습니다");
  }
  if (response.status === 401) throw new BalanceError("키가 맞지 않거나 지워졌습니다");
  if (response.status === 403) throw new BalanceError("키에 허용한 IP 밖에서 불렀습니다");
  if (!response.ok) throw new BalanceError("BizRouter가 " + response.status + "로 답했습니다");
  let billing;
  try {
    billing = await response.json();
  } catch {
    throw new BalanceError("BizRouter의 답을 읽지 못했습니다");
  }
  const credit = amountOf(billing?.[PREPAID]);
  if (credit !== null) return { amount: credit, kind: "credit", at: Date.now() };
  const unbilled = amountOf(billing?.[POSTPAID]);
  if (unbilled !== null) return { amount: unbilled, kind: "unbilled", at: Date.now() };
  throw new BalanceError("답에서 잔액을 찾지 못했습니다");
}

function amountOf(value) {
  if (value === null || value === undefined || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

/** One line for a status bar: "BizRouter ₩12,345 · 14:32", the amount and when it was read. A postpaid
 *  organisation's says 미청구 before the amount. failed: the last reading failed, and this is the one before it. */
export function balanceLine(balance, failed = false) {
  if (!balance) return failed ? "BizRouter 조회 실패" : "BizRouter …";
  const won = "₩" + Math.round(balance.amount).toLocaleString("ko-KR");
  const when = new Date(balance.at);
  const time = String(when.getHours()).padStart(2, "0") + ":" + String(when.getMinutes()).padStart(2, "0");
  return "BizRouter " + (balance.kind === "unbilled" ? "미청구 " : "") + won + " · " + time + (failed ? " · 조회 실패" : "");
}
