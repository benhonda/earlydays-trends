import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";

const GitHubToken = z.object({
  access_token: z.string().min(1),
  scope: z.string().optional(),
  expires_in: z.number().optional(),
  refresh_token: z.string().optional(),
});
const CheckedToken = z.object({ created_at: z.string(), updated_at: z.string(), expires_at: z.string().nullable().optional() });
type AppCredentials = { GITHUB_CLIENT_ID: string; GITHUB_CLIENT_SECRET: string };
const GitHubUser = z.object({ id: z.number(), login: z.string() });
export type GitHubUser = z.infer<typeof GitHubUser>;

async function exchangeCode(env: Env, code: string | null, verifier: string, redirectUri: string): Promise<string> {
  if (!code) throw new AuthorizationError("invalid_request", { description: "GitHub sent no authorization code." });
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
  });
  const body: unknown = await res.json();
  const parsed = GitHubToken.safeParse(body);
  if (!parsed.success) {
    console.log(`[auth] DENIED github token exchange failed: ${JSON.stringify(body)}`);
    throw new AuthorizationError("access_denied", { description: "GitHub sign-in failed." });
  }
  const { access_token, scope, expires_in, refresh_token } = parsed.data;
  console.log(
    `[auth] TOKEN fp=${await fingerprint(access_token)} kind=${access_token.split("_")[0]} scope="${scope ?? ""}" expires_in=${expires_in ?? "none"} refresh=${refresh_token ? "yes" : "no"}`,
  );
  return access_token;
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

export async function signIn(env: Env, code: string | null, verifier: string, redirectUri: string): Promise<GitHubUser> {
  const token = await exchangeCode(env, code, verifier, redirectUri);
  const user = await githubUser(token);
  await env.CACHE_KV.put(tokenKey(String(user.id)), token);
  console.log(`[token-check] github:${user.login} fp=${await fingerprint(token)} ${await checkToken(env, token)}`);
  return user;
}

export const githubToken = (kv: KVNamespace, userId: string) => kv.get(tokenKey(userId));
