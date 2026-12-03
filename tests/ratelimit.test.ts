import assert from "node:assert/strict";
import test from "node:test";
import { clearRateLimit, peek, take } from "../src/lib/ratelimit";

const DAY = 24 * 60 * 60 * 1000;

test("额度用满后拒绝，并给出重置时间", () => {
  clearRateLimit();
  const now = 1_700_000_000_000;

  const first = take("1.2.3.4", 3, now);
  assert.equal(first.ok, true);
  assert.equal(first.remaining, 2);

  take("1.2.3.4", 3, now);
  take("1.2.3.4", 3, now);

  const blocked = take("1.2.3.4", 3, now);
  assert.equal(blocked.ok, false, "第 4 次应该被拦");
  assert.equal(blocked.remaining, 0);
  assert.equal(blocked.resetAt, now + DAY);
});

test("不同 IP 各自计数，互不影响", () => {
  clearRateLimit();
  const now = 1_700_000_000_000;

  take("a", 1, now);
  assert.equal(take("a", 1, now).ok, false);
  assert.equal(take("b", 1, now).ok, true, "b 不该被 a 拖累");
});

test("过了 24 小时额度自动重置", () => {
  clearRateLimit();
  const now = 1_700_000_000_000;

  take("c", 1, now);
  assert.equal(take("c", 1, now).ok, false);

  const tomorrow = now + DAY + 1;
  const reloaded = take("c", 1, tomorrow);
  assert.equal(reloaded.ok, true, "跨天后应该重新给满额度");
  assert.equal(reloaded.remaining, 0);
});

test("peek 只读，不消耗额度", () => {
  clearRateLimit();
  const now = 1_700_000_000_000;

  take("d", 2, now);
  assert.equal(peek("d", now), 1);
  assert.equal(peek("d", now), 1, "peek 不该增加计数");
  assert.equal(take("d", 2, now).ok, true, "还有一次额度");
});
