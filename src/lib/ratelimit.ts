/**
 * 极简限流：每个 IP 每天最多问 N 轮。
 *
 * 为什么要有：公网部署后接口是公开的，任何人都能白嫖服务端的 LLM key。
 * 这是内存版，够挡住随手写的刷量脚本；但它有两个已知局限，写在 README 里：
 *   1. Serverless 实例冷启动会清零；
 *   2. 多实例之间不共享计数。
 * 真要更硬，换 Upstash Redis；对付简历项目，内存 + 账户余额上限已经够用。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_KEYS = 5000;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

export const DEFAULT_PER_DAY = 40;

export function perDayLimit(): number {
  const raw = Number(process.env.RATE_LIMIT_PER_DAY);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_PER_DAY;
}

export interface LimitResult {
  ok: boolean;
  remaining: number;
  resetAt: number;
  limit: number;
}

/** 记一次消耗。now 可注入，方便测试无需等待 */
export function take(key: string, limit = perDayLimit(), now = Date.now()): LimitResult {
  const bucket = buckets.get(key);

  if (!bucket || now >= bucket.resetAt) {
    const fresh: Bucket = { count: 1, resetAt: now + DAY_MS };
    buckets.set(key, fresh);
    if (buckets.size > MAX_KEYS) sweep(now);
    return { ok: true, remaining: limit - 1, resetAt: fresh.resetAt, limit };
  }

  if (bucket.count >= limit) {
    return { ok: false, remaining: 0, resetAt: bucket.resetAt, limit };
  }

  bucket.count += 1;
  return { ok: true, remaining: limit - bucket.count, resetAt: bucket.resetAt, limit };
}

/** 只读查询，不消耗额度 */
export function peek(key: string, now = Date.now()): number {
  const bucket = buckets.get(key);
  if (!bucket || now >= bucket.resetAt) return 0;
  return bucket.count;
}

function sweep(now: number): void {
  for (const [key, bucket] of buckets) {
    if (now >= bucket.resetAt) buckets.delete(key);
  }
}

/** 从反向代理头里取客户端 IP */
export function clientKey(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "anonymous";
}

/** 测试用 */
export function clearRateLimit(): void {
  buckets.clear();
}
