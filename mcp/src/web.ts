import { PRESETS, createGitHub, expandQuery, findRising, measureRepos, type Progress } from "@earlydays/engine";
import { z } from "zod";
import { kvDailyCache } from "./cache";
import { exchangeCode, githubUser } from "./github-oauth";
import { createPkcePair, getUpstreamAuthorizeUrl } from "./upstream-oauth";

const DAILY_DAYS = 180;
const SESSION_COOKIE = "ed_session";
const SESSION_TTL = 30 * 86400;
const LOGIN_TTL = 600;
const SNAPSHOT_KEY = "presets:snapshot";
const SEARCH_PREFIX = "search:";
const SEARCH_TTL = 90 * 86400;
const NOINDEX = { "X-Robots-Tag": "noindex" };

const Session = z.object({ githubToken: z.string().min(1), login: z.string() });
const Login = z.object({ verifier: z.string(), next: z.string() });
const SearchBody = z.object({ q: z.string().trim().min(2).max(80) });

export async function handleWeb(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const route = `${req.method} ${url.pathname}`;
  switch (route) {
    case "GET /api/presets":
      try {
        return json(await presetsSnapshot(env));
      } catch (error) {
        console.log(`[presets] FAILED ${error instanceof Error ? error.message : String(error)}`);
        return json({ error: "Today's numbers aren't ready yet. Try again in a minute." }, 503);
      }
    case "GET /api/me": {
      const session = await readSession(req, env);
      return json({ login: session?.login ?? null });
    }
    case "POST /api/search":
      return search(req, env, ctx);
    case "GET /auth/login":
      return login(url, env);
    case "GET /auth/callback":
      return callback(req, url, env);
    case "POST /auth/logout":
      return logout(req, env);
  }
  const saved = url.pathname.match(/^\/api\/s\/([a-z0-9-]{1,80})$/);
  if (req.method === "GET" && saved) {
    const result = await env.CACHE_KV.get(`${SEARCH_PREFIX}${saved[1]}`);
    return result
      ? new Response(result, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...NOINDEX } })
      : json({ error: "not saved yet" }, 404);
  }
  if (req.method === "GET" && /^\/s\/[a-z0-9-]{1,80}$/.test(url.pathname)) {
    const page = await env.ASSETS.fetch(new Request(new URL("/", url), req));
    const headers = new Headers(page.headers);
    headers.set("X-Robots-Tag", NOINDEX["X-Robots-Tag"]);
    return new Response(page.body, { status: page.status, headers });
  }
  return env.ASSETS.fetch(req);
}

export function searchSlug(query: string): string {
  return query.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

export async function refreshPresets(env: Env): Promise<void> {
  await env.CACHE_KV.put(SNAPSHOT_KEY, JSON.stringify(await buildPresets(env)));
}

async function presetsSnapshot(env: Env) {
  const cached = await env.CACHE_KV.get(SNAPSHOT_KEY, "json");
  if (cached) return cached;
  const fresh = await buildPresets(env);
  await env.CACHE_KV.put(SNAPSHOT_KEY, JSON.stringify(fresh));
  return fresh;
}

async function buildPresets(env: Env) {
  const github = createGitHub(env.GITHUB_SERVER_TOKEN, kvDailyCache(env.CACHE_KV));
  const presets = [];
  for (const p of PRESETS) {
    const report = await measureRepos(github, { repos: [...p.repos], period: "month" }, new Date(), { dailyDays: DAILY_DAYS });
    presets.push({ key: p.key, title: p.title, blurb: p.blurb, period: report.period, results: report.results });
  }
  return { generatedAt: new Date().toISOString(), dailyDays: DAILY_DAYS, presets };
}

async function search(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const session = await readSession(req, env);
  if (!session) return json({ error: "sign-in required" }, 401);
  const body = SearchBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return json({ error: "Type a few words to search for." }, 400);

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = (event: object) => writer.write(encoder.encode(`${JSON.stringify(event)}\n`));
  const github = createGitHub(session.githubToken, kvDailyCache(env.CACHE_KV));
  const queries = expandQuery(body.data.q);

  const run = (async () => {
    try {
      const onProgress = (p: Progress) => void send({ type: "progress", ...p });
      const result = await findRising(github, { queries, period: "month", limit: 20 }, new Date(), { dailyDays: DAILY_DAYS, onProgress });
      const slug = searchSlug(body.data.q);
      const saved = { type: "result", query: body.data.q, slug, measuredAt: new Date().toISOString(), queries, ...result };
      if (slug) await env.CACHE_KV.put(`${SEARCH_PREFIX}${slug}`, JSON.stringify(saved), { expirationTtl: SEARCH_TTL });
      await send(saved);
    } catch (error) {
      console.log(`[search] FAILED github:${session.login} ${error instanceof Error ? error.message : String(error)}`);
      await send({ type: "error", message: error instanceof Error ? error.message : "Search failed." });
    } finally {
      await writer.close();
    }
  })();
  ctx.waitUntil(run);

  return new Response(readable, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}

async function login(url: URL, env: Env): Promise<Response> {
  const next = safeNext(url.searchParams.get("next"));
  const { verifier, challenge } = await createPkcePair();
  const state = randomId();
  await env.CACHE_KV.put(`login:${state}`, JSON.stringify({ verifier, next }), { expirationTtl: LOGIN_TTL });
  const location = getUpstreamAuthorizeUrl({
    upstreamUrl: "https://github.com/login/oauth/authorize",
    clientId: env.GITHUB_CLIENT_ID,
    scope: "",
    redirectUri: `${url.origin}/auth/callback`,
    state,
    codeChallenge: challenge,
  });
  return Response.redirect(location, 302);
}

async function callback(req: Request, url: URL, env: Env): Promise<Response> {
  const state = url.searchParams.get("state") ?? "";
  const stored = Login.safeParse(await env.CACHE_KV.get(`login:${state}`, "json"));
  if (!stored.success) return new Response("This sign-in link expired. Go back and sign in again.", { status: 400 });
  await env.CACHE_KV.delete(`login:${state}`);
  if (url.searchParams.get("error")) return Response.redirect(`${url.origin}${stored.data.next}`, 302);

  const githubToken = await exchangeCode(env, url.searchParams.get("code"), stored.data.verifier, `${url.origin}/auth/callback`);
  const user = await githubUser(githubToken);
  const id = randomId();
  await env.CACHE_KV.put(`session:${id}`, JSON.stringify({ githubToken, login: user.login }), { expirationTtl: SESSION_TTL });
  console.log(`[web-auth] OK github:${user.login}`);
  return new Response(null, {
    status: 302,
    headers: { Location: `${url.origin}${stored.data.next}`, "Set-Cookie": cookie(id, SESSION_TTL, url.protocol === "https:") },
  });
}

async function logout(req: Request, env: Env): Promise<Response> {
  const id = sessionId(req);
  if (id) await env.CACHE_KV.delete(`session:${id}`);
  return new Response(null, { status: 204, headers: { "Set-Cookie": cookie("", 0, new URL(req.url).protocol === "https:") } });
}

async function readSession(req: Request, env: Env) {
  const id = sessionId(req);
  if (!id) return null;
  const parsed = Session.safeParse(await env.CACHE_KV.get(`session:${id}`, "json"));
  return parsed.success ? parsed.data : null;
}

function sessionId(req: Request): string | null {
  const match = req.headers.get("Cookie")?.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]+)`));
  return match?.[1] ?? null;
}

function cookie(value: string, maxAge: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function safeNext(next: string | null): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
