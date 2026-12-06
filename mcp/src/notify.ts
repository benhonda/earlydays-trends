import { EmailClient } from "@cdv2/email";
import { z } from "zod";

declare global {
  interface Env {
    CD2_API_KEY: string;
    NOTIFY_EMAIL: string;
  }
  namespace Cloudflare {
    interface Env {
      CD2_API_KEY: string;
      NOTIFY_EMAIL: string;
    }
  }
}

const FROM = "earlydays <earlydays@notify.theadpharm.com>";
const USAGE_TTL = 35 * 86400;
const MAX_QUERIES = 100;

export type Via = "Claude (MCP)" | "earlydays.dev";
type NotifyEnv = { CACHE_KV: KVNamespace; CD2_API_KEY: string; NOTIFY_EMAIL: string };

const Usage = z.object({
  calls: z.record(z.string(), z.number()).default({}),
  queries: z.array(z.string()).default([]),
  newUsers: z.array(z.string()).default([]),
});
type Usage = z.infer<typeof Usage>;

function weekStart(date: Date): string {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - ((date.getUTCDay() + 6) % 7)));
  return monday.toISOString().slice(0, 10);
}

async function updateUsage(env: NotifyEnv, change: (usage: Usage) => void): Promise<void> {
  const key = `usage:${weekStart(new Date())}`;
  const usage = Usage.parse((await env.CACHE_KV.get(key, "json")) ?? {});
  change(usage);
  await env.CACHE_KV.put(key, JSON.stringify(usage), { expirationTtl: USAGE_TTL });
}

async function send(env: NotifyEnv, kind: string, subject: string, text: string): Promise<void> {
  const client = new EmailClient({ apiKey: env.CD2_API_KEY, baseUrl: "https://send.cd2.adpharm.digital" });
  const { data, error } = await client.send({ from: FROM, to: env.NOTIFY_EMAIL, subject, text });
  console.log(error ? `[notify] FAILED ${kind} ${error.message}` : `[notify] SENT ${kind} id=${data.id}`);
}

export async function recordUse(env: NotifyEnv, login: string, query: string | null): Promise<void> {
  await updateUsage(env, (usage) => {
    usage.calls[login] = (usage.calls[login] ?? 0) + 1;
    if (query && usage.queries.length < MAX_QUERIES) usage.queries.push(`${login}: ${query}`);
  });
}

export async function recordSignIn(env: NotifyEnv, user: { id: number; login: string }, via: Via): Promise<void> {
  const key = `user:${user.id}`;
  if (await env.CACHE_KV.get(key)) return;
  await env.CACHE_KV.put(key, JSON.stringify({ login: user.login, firstSeen: new Date().toISOString(), via }));
  await updateUsage(env, (usage) => void usage.newUsers.push(user.login));
  await send(
    env,
    "new-user",
    `New earlydays user: ${user.login}`,
    `${user.login} just connected for the first time, through ${via}.\n\nhttps://github.com/${user.login}`,
  );
}

export async function weeklyDigest(env: NotifyEnv): Promise<void> {
  const week = weekStart(new Date(Date.now() - 7 * 86400 * 1000));
  const usage = Usage.parse((await env.CACHE_KV.get(`usage:${week}`, "json")) ?? {});
  const users = Object.entries(usage.calls).sort((a, b) => b[1] - a[1]);
  const total = users.reduce((sum, [, n]) => sum + n, 0);
  if (total === 0 && usage.newUsers.length === 0) {
    console.log(`[notify] SKIPPED digest week=${week} no activity`);
    return;
  }
  const text = [
    `Week of ${week}`,
    "",
    `New users: ${usage.newUsers.length ? usage.newUsers.join(", ") : "none"}`,
    `Searches: ${total} by ${users.length} ${users.length === 1 ? "person" : "people"}`,
    "",
    "Who searched:",
    ...users.map(([login, n]) => `  ${login}: ${n}`),
    "",
    `What they searched for${usage.queries.length >= MAX_QUERIES ? ` (first ${MAX_QUERIES})` : ""}:`,
    ...usage.queries.map((q) => `  ${q}`),
  ].join("\n");
  await send(env, "digest", `earlydays this week: ${total} searches, ${usage.newUsers.length} new users`, text);
}
