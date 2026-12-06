import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { recordSignIn, type Via } from "./notify";

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

const GitHubToken = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().optional(),
  refresh_token: z.string().optional(),
});
const StoredToken = z.object({ access: z.string().min(1), refresh: z.string().nullable(), expiresAt: z.number().nullable() });
type StoredToken = z.infer<typeof StoredToken>;
const CheckedToken = z.object({ created_at: z.string(), updated_at: z.string(), expires_at: z.string().nullable().optional() });
const GitHubUser = z.object({ id: z.number(), login: z.string() });
export type GitHubUser = z.infer<typeof GitHubUser>;

type AppCredentials = { GITHUB_CLIENT_ID: string; GITHUB_CLIENT_SECRET: string };
type TokenStore = AppCredentials & { CACHE_KV: KVNamespace };

async function requestToken(app: AppCredentials, grant: Record<string, string>): Promise<StoredToken | null> {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.GITHUB_CLIENT_ID, client_secret: app.GITHUB_CLIENT_SECRET, ...grant }),
  });
  const body: unknown = await res.json();
  const parsed = GitHubToken.safeParse(body);
  if (!parsed.success) {
    console.log(`[auth] DENIED github ${grant.grant_type ?? "code"} exchange failed: ${JSON.stringify(body)}`);
    return null;
  }
  const { access_token, expires_in, refresh_token } = parsed.data;
  return { access: access_token, refresh: refresh_token ?? null, expiresAt: expires_in ? Date.now() + expires_in * 1000 : null };
}

async function describe(token: StoredToken): Promise<string> {
  const expires = token.expiresAt ? new Date(token.expiresAt).toISOString() : "never";
  return `fp=${await fingerprint(token.access)} expires=${expires} refresh=${token.refresh ? "yes" : "no"}`;
}

export async function fingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest).slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function checkToken(app: AppCredentials, token: string): Promise<string> {
  const res = await fetch(`https://api.github.com/applications/${app.GITHUB_CLIENT_ID}/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${app.GITHUB_CLIENT_ID}:${app.GITHUB_CLIENT_SECRET}`)}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "earlydays-trends",
    },
    body: JSON.stringify({ access_token: token }),
  });
  if (!res.ok) return `status=${res.status} ${(await res.text()).slice(0, 200)}`;
  const checked = CheckedToken.safeParse(await res.json());
  if (!checked.success) return `status=${res.status} unreadable`;
  return `status=${res.status} created=${checked.data.created_at} updated=${checked.data.updated_at} expires=${checked.data.expires_at ?? "never"}`;
}

async function githubUser(token: string): Promise<GitHubUser> {
  const res = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "earlydays-trends" },
  });
  return GitHubUser.parse(await res.json());
}

const tokenKey = (userId: string) => `github-token:${userId}`;

async function readToken(store: TokenStore, userId: string): Promise<StoredToken | null> {
  const parsed = StoredToken.safeParse(await store.CACHE_KV.get(tokenKey(userId), "json"));
  return parsed.success ? parsed.data : null;
}

export async function signIn(env: Env, code: string | null, verifier: string, redirectUri: string, via: Via): Promise<GitHubUser> {
  if (!code) throw new AuthorizationError("invalid_request", { description: "GitHub sent no authorization code." });
  const token = await requestToken(env, { code, code_verifier: verifier, redirect_uri: redirectUri });
  if (!token) throw new AuthorizationError("access_denied", { description: "GitHub sign-in failed." });
  const user = await githubUser(token.access);
  await env.CACHE_KV.put(tokenKey(String(user.id)), JSON.stringify(token));
  console.log(`[auth] TOKEN github:${user.login} ${await describe(token)}`);
  await recordSignIn(env, user, via);
  return user;
}

export async function githubToken(store: TokenStore, userId: string): Promise<string | null> {
  const stored = await readToken(store, userId);
  if (!stored) return null;
  if (stored.expiresAt === null || Date.now() < stored.expiresAt - REFRESH_MARGIN_MS) return stored.access;
  const refreshed = stored.refresh ? await requestToken(store, { grant_type: "refresh_token", refresh_token: stored.refresh }) : null;
  if (refreshed) {
    await store.CACHE_KV.put(tokenKey(userId), JSON.stringify(refreshed));
    console.log(`[auth] REFRESHED github-id:${userId} ${await describe(refreshed)}`);
    return refreshed.access;
  }
  const latest = await readToken(store, userId);
  const refreshedElsewhere = latest && latest.access !== stored.access ? latest.access : null;
  console.log(`[auth] REFRESH-FAILED github-id:${userId} ${await describe(stored)} refreshed-elsewhere=${refreshedElsewhere ? "yes" : "no"}`);
  return refreshedElsewhere;
}
