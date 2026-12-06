import { PRESETS, createGitHub, expandQuery, findRising, measureRepos, type GitHub, type Progress } from "@earlydays/engine";
import { z } from "zod";
import { BACKGROUND_NEURON_CAP, DAILY_NEURON_CAP, checkResults } from "./ai";
import { kvDailyCache } from "./cache";
import { githubToken, signIn } from "./github-oauth";
import { recordUse } from "./notify";
import { categoryPage, ranked, renderPage, searchPage, sitemap } from "./pages";
import { createPkcePair, getUpstreamAuthorizeUrl } from "./upstream-oauth";

const DAILY_DAYS = 180;
const SESSION_COOKIE = "ed_session";
const SESSION_TTL = 30 * 86400;
const LOGIN_TTL = 600;
const SNAPSHOT_KEY = "presets:snapshot";
const SEARCH_PREFIX = "search:";
const SEARCH_TTL = 90 * 86400;
const REFRESH_PREFIX = "refresh:";
const REFRESH_TTL = 2 * 86400;
const REFRESH_PER_RUN = 10;
const SEARCHES_PER_DAY = 30;
const RESULTS_BEFORE_CHECK = 30;
const INDEX_PREFIX = "index:";
const INDEX_MAX_AGE_DAYS = 7;
const INDEX_MIN_PROJECTS = 10;
const Listed = z.object({ name: z.string(), url: z.string(), description: z.string().nullable(), gained: z.number(), stars: z.number() }).passthrough();
const SavedSearch = z
  .object({
    query: z.string(),
    measuredAt: z.string(),
    results: z.array(Listed).default([]),
    offTopic: z.array(z.string()).default([]),
    isCategory: z.boolean().nullable().optional(),
  })
  .passthrough();
type SavedSearch = z.infer<typeof SavedSearch>;
const Snapshot = z.object({
  generatedAt: z.string(),
  presets: z.array(z.object({ key: z.string(), title: z.string(), blurb: z.string(), period: z.object({ to: z.string() }), results: z.array(Listed) })),
});

const Session = z.object({ userId: z.string().min(1), login: z.string() });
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
    case "GET /":
      return homePage(req, env);
    case "GET /sitemap.xml":
      return siteMap(env);
  }
  const savedPath = url.pathname.match(/^\/api\/s\/([a-z0-9-]{1,80})$/);
  if (req.method === "GET" && savedPath) {
    const slug = savedPath[1];
    const saved = SavedSearch.safeParse(await env.CACHE_KV.get(`${SEARCH_PREFIX}${slug}`, "json"));
    if (!saved.success) return json({ error: "not saved yet" }, 404);
    const refreshing = measuredBeforeToday(saved.data.measuredAt);
    if (refreshing) await env.CACHE_KV.put(`${REFRESH_PREFIX}${slug}`, "1", { expirationTtl: REFRESH_TTL });
    return json({ ...saved.data, refreshing });
  }
  const searchPath = url.pathname.match(/^\/s\/([a-z0-9-]{1,80})$/);
  if (req.method === "GET" && searchPath?.[1]) return savedSearchPage(req, env, searchPath[1]);
  const categoryPath = url.pathname.match(/^\/c\/([a-z0-9-]{1,80})$/);
  if (req.method === "GET" && categoryPath?.[1]) return categoryPageFor(req, env, categoryPath[1]);
  return env.ASSETS.fetch(req);
}

const shell = (req: Request, env: Env) => env.ASSETS.fetch(new Request(new URL("/", req.url), req));

async function pageSnapshot(env: Env) {
  const parsed = Snapshot.safeParse(await presetsSnapshot(env).catch(() => null));
  return parsed.success ? parsed.data : null;
}

const categoryContent = (p: z.infer<typeof Snapshot>["presets"][number]) => categoryPage(p.key, p.title, p.blurb, ranked(p.results), p.period.to);

async function homePage(req: Request, env: Env): Promise<Response> {
  const snapshot = await pageSnapshot(env);
  return renderPage(await shell(req, env), null, snapshot?.presets.map(categoryContent) ?? []);
}

async function categoryPageFor(req: Request, env: Env, key: string): Promise<Response> {
  const preset = (await pageSnapshot(env))?.presets.find((p) => p.key === key);
  if (!preset) return env.ASSETS.fetch(new Request(new URL("/404", req.url), req));
  return renderPage(await shell(req, env), categoryContent(preset));
}

async function savedSearchPage(req: Request, env: Env, slug: string): Promise<Response> {
  const saved = SavedSearch.safeParse(await env.CACHE_KV.get(`${SEARCH_PREFIX}${slug}`, "json"));
  if (!saved.success) {
    const page = await shell(req, env);
    const headers = new Headers(page.headers);
    headers.set("X-Robots-Tag", "noindex");
    return new Response(page.body, { status: page.status, headers });
  }
  const s = saved.data;
  return renderPage(await shell(req, env), searchPage(slug, s.query, ranked(s.results, new Set(s.offTopic)), s.measuredAt.slice(0, 10), isIndexable(s)));
}

function isIndexable(s: SavedSearch): boolean {
  const ageDays = (Date.now() - Date.parse(s.measuredAt)) / 86400000;
  return s.isCategory === true && ageDays <= INDEX_MAX_AGE_DAYS && ranked(s.results, new Set(s.offTopic)).length >= INDEX_MIN_PROJECTS;
}

async function siteMap(env: Env): Promise<Response> {
  const snapshot = await pageSnapshot(env);
  const today = new Date().toISOString().slice(0, 10);
  const { keys } = await env.CACHE_KV.list({ prefix: INDEX_PREFIX, limit: 1000 });
  return sitemap([
    { path: "/", lastmod: snapshot?.generatedAt.slice(0, 10) ?? today },
    ...PRESETS.map((p) => ({ path: `/c/${p.key}`, lastmod: snapshot?.generatedAt.slice(0, 10) ?? today })),
    ...keys.map((k) => ({ path: `/s/${k.name.slice(INDEX_PREFIX.length)}`, lastmod: String((k.metadata as { measuredOn?: string } | null)?.measuredOn ?? today) })),
  ]);
}

export function searchSlug(query: string): string {
  return query.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

export async function refreshPresets(env: Env): Promise<void> {
  await env.CACHE_KV.put(SNAPSHOT_KEY, JSON.stringify(await buildPresets(env)));
}

export async function refreshSavedSearches(env: Env): Promise<void> {
  const { keys } = await env.CACHE_KV.list({ prefix: REFRESH_PREFIX, limit: REFRESH_PER_RUN });
  const github = createGitHub(env.GITHUB_SERVER_TOKEN, kvDailyCache(env.CACHE_KV));
  for (const { name } of keys) {
    const slug = name.slice(REFRESH_PREFIX.length);
    const saved = SavedSearch.safeParse(await env.CACHE_KV.get(`${SEARCH_PREFIX}${slug}`, "json"));
    try {
      if (saved.success && measuredBeforeToday(saved.data.measuredAt)) {
        await measureAndSave(env, github, saved.data.query, BACKGROUND_NEURON_CAP);
        console.log(`[refresh] OK ${slug}`);
      }
      await env.CACHE_KV.delete(name);
    } catch (error) {
      console.log(`[refresh] FAILED ${slug} ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function measureAndSave(env: Env, github: GitHub, query: string, aiCap: number, onProgress?: (p: Progress) => void) {
  const queries = expandQuery(query);
  const result = await findRising(github, { queries, period: "month", limit: RESULTS_BEFORE_CHECK }, new Date(), { dailyDays: DAILY_DAYS, onProgress });
  const { offTopic, isCategory } = await checkResults(env, query, result.results, aiCap);
  const slug = searchSlug(query);
  const measuredAt = new Date().toISOString();
  const saved = { type: "result", query, slug, measuredAt, queries, offTopic, isCategory, ...result };
  if (!slug) return saved;
  await env.CACHE_KV.put(`${SEARCH_PREFIX}${slug}`, JSON.stringify(saved), { expirationTtl: SEARCH_TTL });
  const check = SavedSearch.safeParse(saved);
  if (check.success && isIndexable(check.data)) {
    await env.CACHE_KV.put(`${INDEX_PREFIX}${slug}`, "1", { expirationTtl: INDEX_MAX_AGE_DAYS * 86400, metadata: { measuredOn: measuredAt.slice(0, 10) } });
  } else {
    await env.CACHE_KV.delete(`${INDEX_PREFIX}${slug}`);
  }
  return saved;
}

function measuredBeforeToday(measuredAt: string): boolean {
  return measuredAt.slice(0, 10) < new Date().toISOString().slice(0, 10);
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
  const usedKey = `searches:${session.login}:${new Date().toISOString().slice(0, 10)}`;
  const used = Number((await env.CACHE_KV.get(usedKey)) ?? 0);
  if (used >= SEARCHES_PER_DAY) return json({ error: `You've run ${SEARCHES_PER_DAY} searches today. Saved searches still open, and new ones work again after midnight UTC.` }, 429);
  await env.CACHE_KV.put(usedKey, String(used + 1), { expirationTtl: 2 * 86400 });
  await recordUse(env, session.login, `website: ${body.data.q}`);

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = (event: object) => writer.write(encoder.encode(`${JSON.stringify(event)}\n`));
  const token = await githubToken(env, session.userId);
  if (!token) return json({ error: "sign-in required" }, 401);
  const github = createGitHub(token, kvDailyCache(env.CACHE_KV));

  const run = (async () => {
    try {
      const saved = await measureAndSave(env, github, body.data.q, DAILY_NEURON_CAP, (p) => void send({ type: "progress", ...p }));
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

  const user = await signIn(env, url.searchParams.get("code"), stored.data.verifier, `${url.origin}/auth/callback`, "earlydays.dev");
  const id = randomId();
  await env.CACHE_KV.put(`session:${id}`, JSON.stringify({ userId: String(user.id), login: user.login }), { expirationTtl: SESSION_TTL });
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
