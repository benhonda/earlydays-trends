import { z } from "zod";

const API = "https://api.github.com";
const MAX_RATE_LIMIT_WAIT_MS = 65_000;

const Repo = z.object({
  full_name: z.string(),
  html_url: z.string(),
  description: z.string().nullable(),
  topics: z.array(z.string()).default([]),
  language: z.string().nullable(),
  license: z.object({ spdx_id: z.string().nullable() }).nullable(),
  created_at: z.string(),
  pushed_at: z.string(),
  stargazers_count: z.number(),
  forks_count: z.number(),
  open_issues_count: z.number(),
  archived: z.boolean(),
  fork: z.boolean(),
});
export type Repo = z.infer<typeof Repo>;

const SearchResult = z.object({ total_count: z.number(), items: z.array(Repo) });

const StarWeek = z.object({
  week: z.number(),
  total: z.number(),
  days: z.array(z.number()).length(7),
});
export type StarWeek = z.infer<typeof StarWeek>;

const FullRepo = Repo.extend({ subscribers_count: z.number() });
export type FullRepo = z.infer<typeof FullRepo>;

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly requestId: string | null,
  ) {
    super(message);
  }
}

export type GitHub = ReturnType<typeof createGitHub>;

export type DailyCache = (key: string, load: () => Promise<unknown>) => Promise<unknown>;

const noCache: DailyCache = (_key, load) => load();

export function createGitHub(token: string, cache: DailyCache = noCache) {
  async function request(path: string, retried = false): Promise<Response> {
    const res = await fetch(`${API}${path}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "earlydays-trends",
      },
    });
    if (res.ok) return res;
    const body = await res.text();
    const requestId = res.headers.get("x-github-request-id");
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const waitMs = reset * 1000 - Date.now() + 1000;
      const windowExhausted = res.headers.get("x-ratelimit-remaining") === "0";
      if (!retried && windowExhausted && waitMs > 0 && waitMs <= MAX_RATE_LIMIT_WAIT_MS) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        return request(path, true);
      }
      const at = reset ? new Date(reset * 1000).toISOString() : "unknown";
      throw new GitHubError(res.status, `GitHub rate limit hit on ${path}. Resets at ${at}. ${body}`, requestId);
    }
    throw new GitHubError(res.status, `GitHub ${res.status} on ${path}: ${body}`, requestId);
  }

  return {
    async searchRepos(q: string) {
      const params = new URLSearchParams({ q, sort: "stars", order: "desc", per_page: "100" });
      const res = await request(`/search/repositories?${params}`);
      return SearchResult.parse(await res.json());
    },

    async starHistory(fullName: string) {
      const raw = await cache(`star-history:${fullName.toLowerCase()}`, async () =>
        (await request(`/repos/${fullName}/stargazers/history`)).json(),
      );
      return z.array(StarWeek).parse(raw);
    },

    async repo(fullName: string) {
      const res = await request(`/repos/${fullName}`);
      return FullRepo.parse(await res.json());
    },

    async contributors(fullName: string) {
      const res = await request(`/repos/${fullName}/contributors?per_page=1&anon=1`);
      const last = res.headers.get("link")?.match(/[?&]page=(\d+)>; rel="last"/)?.[1];
      if (last) return Number(last);
      const body: unknown = await res.json().catch(() => []);
      return Array.isArray(body) ? body.length : 0;
    },
  };
}
