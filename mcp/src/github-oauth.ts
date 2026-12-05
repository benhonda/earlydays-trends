import { AuthorizationError } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";

const GitHubToken = z.object({ access_token: z.string().min(1) });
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
  return parsed.data.access_token;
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
  return user;
}

export const githubToken = (kv: KVNamespace, userId: string) => kv.get(tokenKey(userId));

export const forgetGithubToken = (kv: KVNamespace, userId: string) => kv.delete(tokenKey(userId));
