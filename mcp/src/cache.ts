import type { DailyCache } from "@earlydays/engine";

export function kvDailyCache(kv: KVNamespace, now = new Date()): DailyCache {
  const day = now.toISOString().slice(0, 10);
  const secondsToMidnight = Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000);
  return async (key, load) => {
    const dated = `${day}:${key}`;
    const hit = await kv.get(dated, "json");
    if (hit !== null) return hit;
    const value = await load();
    await kv.put(dated, JSON.stringify(value), { expirationTtl: Math.max(secondsToMidnight, 60) });
    return value;
  };
}
