import { z } from "zod";
import { GitHubError, type FullRepo, type GitHub, type Repo, type StarWeek } from "./github";

export const PERIOD_DAYS = { week: 7, month: 30, quarter: 90 } as const;
const Period = z.enum(["week", "month", "quarter"]).default("month");
const RepoName = z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/, "Use owner/name, e.g. ggml-org/whisper.cpp");

export const FindRisingInput = z.object({
  queries: z.array(z.string().trim().min(1)).min(1).max(6),
  period: Period,
  language: z.string().trim().min(1).optional(),
  age: z.enum(["new", "established", "any"]).default("any"),
  minStars: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export const MeasureReposInput = z.object({
  repos: z.array(RepoName).min(1).max(30),
  period: Period,
});

export const StarHistoryInput = z.object({
  repo: RepoName,
  days: z.number().int().min(7).max(180).default(90),
});

export type RepoMomentum = {
  name: string;
  url: string;
  description: string | null;
  topics: string[];
  language: string | null;
  license: string | null;
  archived: boolean;
  createdAt: string;
  pushedAt: string;
  stage: "new" | "established";
  stars: number;
  gained: number;
  gainedPrevious: number;
  peakTwoDayShare: number;
  forks: number;
  watchers: number;
  contributors: number;
  openIssuesAndPrs: number;
};

type PeriodRange = { from: string; to: string; days: number };

const DAY_MS = 86_400_000;
const ACTIVE_WITHIN_DAYS = 30;
const NEW_UNDER_DAYS = 365;
const PRECUT_BY_VELOCITY = 120;
const PRECUT_BY_TOTAL = 30;
const NOT_MEASURABLE = new Set([404, 409, 451]);

export async function findRising(github: GitHub, rawInput: unknown, now = new Date()) {
  const input = FindRisingInput.parse(rawInput);
  const clock = clockFor(now, PERIOD_DAYS[input.period]);

  const queries = buildQueries(input, clock.today);
  const pages = await mapLimit(queries, 4, (q) => github.searchRepos(q));
  const unique = new Map<string, Repo>();
  for (const page of pages) for (const r of page.items) if (!r.fork && !r.archived) unique.set(r.full_name, r);

  const candidates = precut([...unique.values()], clock.today);
  const skipped: string[] = [];
  const scored = (
    await mapLimit(candidates, 10, async (repo) => {
      const growth = await measurable(skipped, repo.full_name, async () => measure(await github.starHistory(repo.full_name), clock));
      return growth && { name: repo.full_name, growth };
    })
  ).filter((s) => s !== null);

  const top = scored.sort((a, b) => b.growth.gained - a.growth.gained).slice(0, input.limit);
  const results = await mapLimit(top, 5, async ({ name, growth }) => {
    const [repo, contributors] = await Promise.all([github.repo(name), github.contributors(name)]);
    return momentum(repo, growth, contributors, clock.today);
  });

  return {
    period: clock.range,
    searches: queries.length,
    candidatesFound: unique.size,
    candidatesScored: scored.length,
    skipped,
    results,
  };
}

export async function measureRepos(github: GitHub, rawInput: unknown, now = new Date()) {
  const input = MeasureReposInput.parse(rawInput);
  const clock = clockFor(now, PERIOD_DAYS[input.period]);
  const notFound: string[] = [];
  const measured = await mapLimit([...new Set(input.repos)], 5, (name) =>
    measurable(notFound, name, async () => {
      const [repo, history, contributors] = await Promise.all([
        github.repo(name),
        github.starHistory(name),
        github.contributors(name),
      ]);
      return momentum(repo, measure(history, clock), contributors, clock.today);
    }),
  );
  const results = measured.filter((m) => m !== null).sort((a, b) => b.gained - a.gained);
  return { period: clock.range, notFound, results };
}

export async function starHistory(github: GitHub, rawInput: unknown, now = new Date()) {
  const input = StarHistoryInput.parse(rawInput);
  const clock = clockFor(now, input.days);
  const byDay = dailyStars(await github.starHistory(input.repo));
  const daily = Array.from({ length: input.days }, (_, i) => {
    const day = clock.todayStart - (input.days - i) * DAY_MS;
    return { date: isoDate(new Date(day)), stars: byDay.get(day) ?? 0 };
  });
  return { repo: input.repo, period: clock.range, total: sum(daily.map((d) => d.stars)), daily };
}

type Clock = { todayStart: number; today: Date; days: number; range: PeriodRange };

function clockFor(now: Date, days: number): Clock {
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return {
    todayStart,
    today: new Date(todayStart),
    days,
    range: { from: isoDate(new Date(todayStart - days * DAY_MS)), to: isoDate(new Date(todayStart - DAY_MS)), days },
  };
}

async function measurable<T>(misses: string[], name: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GitHubError && NOT_MEASURABLE.has(e.status)) {
      misses.push(`${name} (${e.status})`);
      return null;
    }
    throw e;
  }
}

type Growth = ReturnType<typeof measure>;

function momentum(repo: FullRepo, growth: Growth, contributors: number, today: Date): RepoMomentum {
  return {
    name: repo.full_name,
    url: repo.html_url,
    description: repo.description,
    topics: repo.topics,
    language: repo.language,
    license: repo.license?.spdx_id ?? null,
    archived: repo.archived,
    createdAt: repo.created_at,
    pushedAt: repo.pushed_at,
    stage: ageDays(repo, today) < NEW_UNDER_DAYS ? "new" : "established",
    stars: repo.stargazers_count,
    ...growth,
    forks: repo.forks_count,
    watchers: repo.subscribers_count,
    contributors,
    openIssuesAndPrs: repo.open_issues_count,
  };
}

type Band = { stage: "new" | "established"; createdQualifier: string; requirePush: boolean };

function ageBands(today: Date): Band[] {
  const ago = (days: number) => isoDate(new Date(today.getTime() - days * DAY_MS));
  return [
    { stage: "new", createdQualifier: `created:>=${ago(90)}`, requirePush: false },
    { stage: "new", createdQualifier: `created:${ago(NEW_UNDER_DAYS)}..${ago(91)}`, requirePush: true },
    { stage: "established", createdQualifier: `created:${ago(3 * 365)}..${ago(NEW_UNDER_DAYS + 1)}`, requirePush: true },
    { stage: "established", createdQualifier: `created:<${ago(3 * 365)}`, requirePush: true },
  ];
}

function buildQueries(input: z.infer<typeof FindRisingInput>, today: Date): string[] {
  const pushedSince = isoDate(new Date(today.getTime() - ACTIVE_WITHIN_DAYS * DAY_MS));
  const bands = ageBands(today).filter((b) => input.age === "any" || b.stage === input.age);
  return input.queries.flatMap((q) =>
    bands.map((b) =>
      [
        q,
        b.createdQualifier,
        b.requirePush ? `pushed:>=${pushedSince}` : "",
        "archived:false",
        input.language ? `language:"${input.language}"` : "",
        input.minStars !== undefined ? `stars:>=${input.minStars}` : "",
      ]
        .filter(Boolean)
        .join(" "),
    ),
  );
}

function ageDays(repo: Repo, today: Date): number {
  return (today.getTime() - Date.parse(repo.created_at)) / DAY_MS;
}

function precut(repos: Repo[], today: Date): Repo[] {
  const velocity = (r: Repo) => r.stargazers_count / Math.max(ageDays(r, today), 14);
  const byVelocity = [...repos].sort((a, b) => velocity(b) - velocity(a)).slice(0, PRECUT_BY_VELOCITY);
  const picked = new Set(byVelocity.map((r) => r.full_name));
  const byTotal = [...repos]
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .filter((r) => !picked.has(r.full_name))
    .slice(0, PRECUT_BY_TOTAL);
  return [...byVelocity, ...byTotal];
}

function dailyStars(weeks: StarWeek[]): Map<number, number> {
  const byDay = new Map<number, number>();
  for (const w of weeks) w.days.forEach((n, i) => byDay.set(w.week * 1000 + i * DAY_MS, n));
  return byDay;
}

function measure(weeks: StarWeek[], clock: Clock) {
  const byDay = dailyStars(weeks);
  const window = (endExclusive: number) =>
    Array.from({ length: clock.days }, (_, i) => byDay.get(endExclusive - (i + 1) * DAY_MS) ?? 0);
  const current = window(clock.todayStart);
  const previous = window(clock.todayStart - clock.days * DAY_MS);
  const gained = sum(current);
  const peakTwo = sum([...current].sort((a, b) => b - a).slice(0, 2));
  return { gained, gainedPrevious: sum(previous), peakTwoDayShare: gained ? round2(peakTwo / gained) : 0 };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  const queue = items.entries();
  const worker = async () => {
    for (const [i, item] of queue) out[i] = await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function sum(ns: number[]): number {
  return ns.reduce((a, b) => a + b, 0);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
