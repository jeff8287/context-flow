// The Orca and the Herdr plugin carry their own copies of the files they share, and read BizRouter's balance the same
// way: from a stand-in that answers as BizRouter's /billing does, since a test has no key of its own.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { asScript, COPIES, SCREEN, SCREEN_PLACES } from "../sync.mjs";
import { BalanceError, balanceLine, readBalance } from "../shared/bizrouter.mjs";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "sk-br-usage-v1-" + "k".repeat(32);

test("each plugin's copy of a shared file is the file itself (node integrations/sync.mjs copies them)", () => {
  for (const [name, places] of Object.entries(COPIES)) {
    const source = readFileSync(join(here, "shared", name), "utf8");
    for (const place of places) assert.equal(readFileSync(join(here, place), "utf8"), source, place + " differs from shared/" + name);
  }
});

test("each plugin's copy of the screen's modules is the module with its types taken out, and nothing else is kept beside them", async () => {
  for (const [place, ending] of Object.entries(SCREEN_PLACES)) {
    const made = SCREEN.map((source) => basename(source, ".ts") + ending);
    assert.deepEqual(readdirSync(join(here, place)).sort(), [...made].sort(), place + " holds other files than the screen's modules");
    for (const source of SCREEN) assert.equal(readFileSync(join(here, place, basename(source, ".ts") + ending), "utf8"), asScript(source, ending), place + "/" + basename(source, ".ts") + ending + " differs from " + source + " (node integrations/sync.mjs)");
  }
  // the copies run as they are: the way of a piece, worked out by the Herdr pane's copy as the screen works it out
  const way = await import("../herdr/lib/web/way.mjs");
  const rows = way.wayOf({ piece: { sessionId: "b", itemId: "b:1", start: 0, end: 2 }, text: "합계", steps: [] }, new Map([["b:1", { id: "b:1", sessionId: "b", kind: "prompt", at: 5 }]]), 0);
  assert.deepEqual(rows.map((row) => row.note), ["따라가는 조각 · 지시"]);
});

test("BizRouter's balance is read with the usage key alone: credit held, or used and not yet billed; a failure says why without the key", async () => {
  let answer = { status: 200, body: {} };
  const asked = [];
  const server = createServer((request, response) => {
    asked.push(request.headers.authorization);
    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/billing";
  try {
    answer = { status: 200, body: { credit_balance_krw: "12345.6", outstanding_balance_krw: null } };
    const credit = await readBalance(KEY, { url });
    assert.deepEqual([credit.amount, credit.kind], [12345.6, "credit"]);
    assert.match(balanceLine(credit), /^BizRouter ₩12,346 · \d\d:\d\d$/);
    assert.equal(asked.at(-1), "Bearer " + KEY);

    answer = { status: 200, body: { credit_balance_krw: null, outstanding_balance_krw: "3000" } };
    const unbilled = await readBalance(KEY, { url });
    assert.match(balanceLine(unbilled), /^BizRouter 미청구 ₩3,000 · \d\d:\d\d$/);
    // a reading that failed keeps the one before on show, marked
    assert.match(balanceLine(unbilled, true), /^BizRouter 미청구 ₩3,000 · \d\d:\d\d · 조회 실패$/);
    assert.equal(balanceLine(null, true), "BizRouter 조회 실패");

    for (const [status, body, reason] of [[401, { error: "bad key " + KEY }, /키가 맞지 않거나/], [403, {}, /허용한 IP/], [500, {}, /500/], [200, { something: 1 }, /잔액을 찾지 못했습니다/]]) {
      answer = { status, body };
      const failure = await readBalance(KEY, { url }).catch((error) => error);
      assert.ok(failure instanceof BalanceError);
      assert.match(failure.message, reason);
      assert.ok(!failure.message.includes(KEY));
    }
    // a key that is not a usage key is never sent anywhere
    const before = asked.length;
    await assert.rejects(readBalance("sk-br-v1-" + "m".repeat(32), { url }), /사용량 조회 전용 키/);
    assert.equal(asked.length, before);
  } finally {
    server.close();
  }
  // nowhere to be reached
  const away = await readBalance(KEY, { url: "http://127.0.0.1:9/billing" }).catch((error) => error);
  assert.match(away.message, /닿지 못했습니다/);
});
