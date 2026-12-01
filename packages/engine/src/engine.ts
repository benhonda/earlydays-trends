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
  daily?: number[];
};

export type Progress = { step: "search" | "history" | "backing"; done: number; total: number; found?: number };
export type RunOptions = { dailyDays?: number; onProgress?: (p: Progress) => void };

type PeriodRange = { from: string; to: string; days: number };

const DAY_MS = 86_400_000;
const ACTIVE_WITHIN_DAYS = 30;
const NEW_UNDER_DAYS = 365;
const PRECUT_BY_VELOCITY = 120;
const PRECUT_BY_TOTAL = 30;
const PRECUT_BY_TOPIC = 30;
const NOT_MEASURABLE = new Set([404, 409, 451]);

export async function findRising(github: GitHub, rawInput: unknown, now = new Date(), opts: RunOptions = {}) {
  const input = FindRisingInput.parse(rawInput);
  const clock = clockFor(now, PERIOD_DAYS[input.period]);
  const report = progress(opts);

  const queries = buildQueries(input, clock.today);
  const pages = await mapLimit(queries, 4, (q) => github.searchRepos(q), report("search", queries.length));
  const unique = new Map<string, Repo>();
  for (const page of pages) for (const r of page.items) if (!r.fork && !r.archived) unique.set(r.full_name, r);

  const searchedTopics = new Set(input.queries.filter((q) => q.startsWith("topic:")).map((q) => q.slice(6)));
  const candidates = precut([...unique.values()], clock.today, searchedTopics);
  const skipped: string[] = [];
  const scored = (
    await mapLimit(
      candidates,
      10,
      async (repo) => {
        const measured = await measurable(skipped, repo.full_name, async () => {
          const weeks = await github.starHistory(repo.full_name);
          return { growth: measure(weeks, clock), daily: opts.dailyDays ? dailySeries(weeks, clock, opts.dailyDays) : undefined };
        });
        return measured && { name: repo.full_name, ...measured };
      },
      report("history", candidates.length, unique.size),
    )
  ).filter((s) => s !== null);

  const top = scored.sort((a, b) => b.growth.gained - a.growth.gained).slice(0, input.limit);
  const results = await mapLimit(
    top,
    5,
    async ({ name, growth, daily }) => {
      const [repo, contributors] = await Promise.all([github.repo(name), github.contributors(name)]);
      return momentum(repo, growth, contributors, clock.today, daily);
    },
    report("backing", top.length),
  );

  return {
    period: clock.range,
    searches: queries.length,
    candidatesFound: unique.size,
    candidatesScored: scored.length,
    skipped,
    results,
  };
}

export async function measureRepos(github: GitHub, rawInput: unknown, now = new Date(), opts: RunOptions = {}) {
  const input = MeasureReposInput.parse(rawInput);
  const clock = clockFor(now, PERIOD_DAYS[input.period]);
  const notFound: string[] = [];
  const names = [...new Set(input.repos)];
  const measured = await mapLimit(
    names,
    5,
    (name) =>
      measurable(notFound, name, async () => {
        const [repo, history, contributors] = await Promise.all([
          github.repo(name),
          github.starHistory(name),
          github.contributors(name),
        ]);
        const daily = opts.dailyDays ? dailySeries(history, clock, opts.dailyDays) : undefined;
        return momentum(repo, measure(history, clock), contributors, clock.today, daily);
      }),
    progress(opts)("history", names.length),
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

function momentum(repo: FullRepo, growth: Growth, contributors: number, today: Date, daily?: number[]): RepoMomentum {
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
    ...(daily ? { daily } : {}),
  };
}

const QUALIFIERS = new Set(["a", "an", "the", "for", "best", "good", "top", "local", "private", "offline", "free", "open", "source", "app", "apps", "tool", "tools", "library", "libraries", "self", "hosted", "selfhosted", "alternative", "alternatives"]);

const SPELLED_OUT: Record<string, string> = {
  db: "database",
  dbs: "databases",
  k8s: "kubernetes",
  auth: "authentication",
  js: "javascript",
  ts: "typescript",
  ml: "machine learning",
  stt: "speech to text",
  tts: "text to speech",
  i18n: "internationalization",
  ocr: "optical character recognition",
};

/**
 * One plain-language search becomes the phrasings GitHub search needs. GitHub matches every word, so
 * "local speech to text" misses most speech-to-text apps and "vector db" misses every project that
 * says "vector database": we also search the core phrase without qualifier words, with abbreviations
 * spelled out, its hyphenated form and its topics.
 */
export function expandQuery(text: string): string[] {
  const typed = text.trim().replace(/\s+/g, " ").toLowerCase();
  if (typed.startsWith("topic:")) return [typed];
  const core = typed.split(" ").filter((w) => !QUALIFIERS.has(w)).join(" ") || typed;
  const spelled = core.split(" ").map((w) => SPELLED_OUT[w] ?? w).join(" ");
  const slug = (phrase: string) => phrase.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const variants = [typed, core, spelled, `topic:${slug(spelled)}`, spelled.includes(" ") ? slug(spelled) : "", `topic:${slug(core)}`];
  return [...new Set(variants.filter((v) => v && v !== "topic:"))].slice(0, 5);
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

function precut(repos: Repo[], today: Date, searchedTopics: Set<string>): Repo[] {
  const velocity = (r: Repo) => r.stargazers_count / Math.max(ageDays(r, today), 14);
  const byStars = [...repos].sort((a, b) => b.stargazers_count - a.stargazers_count);
  const picked = new Map<string, Repo>();
  const take = (list: Repo[], n: number) => {
    for (const r of list.filter((r) => !picked.has(r.full_name)).slice(0, n)) picked.set(r.full_name, r);
  };
  take(byStars.filter((r) => r.topics.some((t) => searchedTopics.has(t))), PRECUT_BY_TOPIC);
  take([...repos].sort((a, b) => velocity(b) - velocity(a)), PRECUT_BY_VELOCITY);
  take(byStars, PRECUT_BY_TOTAL);
  return [...picked.values()];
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

function dailySeries(weeks: StarWeek[], clock: Clock, days: number): number[] {
  const byDay = dailyStars(weeks);
  return Array.from({ length: days }, (_, i) => byDay.get(clock.todayStart - (days - i) * DAY_MS) ?? 0);
}

function progress(opts: RunOptions) {
  return (step: Progress["step"], total: number, found?: number) => {
    let done = 0;
    const extra = found === undefined ? {} : { found };
    opts.onProgress?.({ step, done, total, ...extra });
    return () => opts.onProgress?.({ step, done: ++done, total, ...extra });
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>, onDone?: () => void): Promise<R[]> {
  const out = new Array<R>(items.length);
  const queue = items.entries();
  const worker = async () => {
    for (const [i, item] of queue) {
      out[i] = await fn(item);
      onDone?.();
    }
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
