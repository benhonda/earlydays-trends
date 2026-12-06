> **Status: EXPLORING** · 2026-12-02 · provisional
> Records our thinking as of the date above — NOT a contract. Before acting on anything
> here, confirm it still matches the current goal. When it conflicts with where we're
> actually headed now, the current goal wins: flag the conflict, don't silently obey.

# Spec

## Goal

A filterable scouting report for open source. An AI agent (or a curious person) asks "top prospects in *this niche*" and gets the repos actually gaining stars there, measured from GitHub's data, not from a model's memory.

Trending sites give one global list. This answers "top prospects in local speech-to-text apps, rising this month".

## Not in scope

- **Recommending.** We return evidence; the agent judges. `[settled]`
- **Copying github.com/trending.** Brittle, and the wrong question. `[settled]`
- **A blended 0-100 score.** Raw numbers only. `[settled]`
- **Proving star farming.** Stargazer lists are closed to non-owners since 2026-06-30 (checked 2026-11-30: 404). We show backing numbers and flags, never a verdict. `[settled]`
- **Package registries** (npm, PyPI downloads). `[assumption]` GitHub stars are enough for v1.
- **Security or licence review.** `[settled]`
- **Contributions by pull request.** Well-argued issues only. `[settled]`

## How a request works

All numbers checked live on 2026-11-30.

1. **The agent sends 1–6 phrasings and topics** for one niche (e.g. `speech to text`, `dictation`, `topic:speech-to-text`). The agent's own model does every judgment call; we run no AI. `[settled]`
2. **Each phrasing runs as 4 age-banded searches**, sorted by stars, top 100 each:
   - created in the last 90 days
   - 90 days – 1 year, pushed in the last 30 days
   - 1 – 3 years, pushed in the last 30 days
   - 3+ years, pushed in the last 30 days

   Why bands: one "active repos" search cut off at 158 stars; per band the cutoff fell to about 10–20. `[assumption]` band edges.
3. **Merge and remove duplicates.** Drop forks and archived repos.
4. **Pre-cut to ~150 candidates** by stars per month of age, plus the top established repos by total stars. Search data only, no extra calls. `[assumption]` the 150 and the mix.
5. **Measure growth** with `GET /repos/{o}/{r}/stargazers/history`: stars gained per week and per day, for this period and the one before.
6. **Rank by stars gained in the period.** For the top results only, fetch backing numbers (forks, watchers, contributors, open issues).
7. **Return the top N** (default 20).

### Limits (per GitHub token)

| | Limit | What it means |
|---|---|---|
| Search | 30 / minute, 1,000 results per query | 4 bands × 5 phrasings = 20 searches ≈ 1 fresh request per minute |
| Other calls (history, repo details) | 5,000 / hour | ~150–200 per fresh request before caching |
| No token | 60 / hour | Unusable; every request needs a token |

## Tool shape

Tools the agent composes; the server does bulk measurement, the agent does judgment. No fixed pipeline: strategy goes in server-level instructions as guidance. `[settled]` 2026-11-30. Input schemas live in `src/engine.ts`.

| Tool | Does | Agent uses it to |
|---|---|---|
| `find_software(queries, period, language?, age?, minStars?, limit?)` | Steps 1–7 above | Discover what it doesn't already know |
| `measure_repos(repos[], period)` | Growth + backing numbers for named repos | Check candidates from its own memory or web search against live numbers |
| `star_history(repo, days?)` | Daily star counts | Inspect a spike before trusting it |

Each measured repo: name, url, description, topics, language, licence, archived, created, last push, total stars, **stars gained this period**, stars gained the period before, new/established tag, share of the gain from the best two days, forks, watchers, contributors, open issues + PRs.

Server instructions should say: search is word matching, so crowded niches return adjacent repos; filter on descriptions, narrow phrasings, or name known tools in `measure_repos`.

**Tool descriptions lead with when to use them, not what they do.** `[settled]` 2026-12-01. They name the trigger (someone looking for software, "best X", "alternatives to Y") and the main tool is `find_software`. On their own they were not enough: claude.ai loaded the tools and still used web search (checked in the Worker logs, 2026-12-01).

**A skill is what makes agents use it unprompted.** `[settled]` 2026-12-01. The repo is a plugin marketplace (`.claude-plugin/marketplace.json`) listing one plugin, `plugin/`: the connector (`plugin/.mcp.json`) plus the `find-software` skill. Installed from `benhonda/earlydays-trends`, claude.ai called `find_software` and `measure_repos` for "private voice to text app" without being told. Apps without skills get a one-line rule to paste on earlydays.dev. Listing the plugin in Anthropic's directory is `[open]`.

Flags (thresholds `[open]`, to be tuned on real examples):
- `spiky`: most of the period's gain landed on 1–2 days
- `thin-backing`: forks or contributors far below what the star count suggests

`[open]` a second tool for "hottest across everything" (no niche). Probably not; the age bands need a niche to stay sharp.

## Access and privacy

- **Sign in with GitHub**, through the MCP client's normal OAuth flow. No permissions requested, so the token can only read public data. Each user brings their own rate limits. `[assumption]` users accept needing a GitHub account.
- **We store no queries.** Only repo-level public data is cached, keyed by repo and day, never by query. `[settled]`
- **Cache** each repo's star history for one UTC day, shared across users. It's public data. `[assumption]` one day is fresh enough.

## Stack

Bun workspace, one folder per deployable. `[settled]` 2026-11-30

| Folder | What |
|---|---|
| `packages/engine/` | Ranking engine + GitHub client, shared by every surface. `task scout` runs it from the command line. |
| `mcp/` | Cloudflare Worker: the MCP endpoint and its GitHub sign-in. |
| `web/` | Step 3: the website, served by the same Cloudflare Worker at `earlydays.dev`, sharing its KV cache. `[settled]` 2026-12-01 |

The MCP Worker uses `@cloudflare/workers-oauth-provider` with GitHub as the upstream sign-in. `[settled]` 2026-11-30. Checked that day:
- **Needs Workers Paid ($5/month).** The free plan allows 50 outbound calls per request; `find_software` makes ~210. Paid allows 10,000.
- **Cache in Workers KV,** keyed by repo and UTC day. Chosen while the Worker was on `workers.dev`, where the Cache API doesn't work; kept on the custom domain because it's proven.
- **One GitHub token per user, in `CACHE_KV` (`mcp/src/github-oauth.ts`).** Grants and web sessions hold only the GitHub user id, and every sign-in replaces the stored token. No scopes requested. The GitHub OAuth App has expiring tokens on: access tokens last 8 hours and come with a refresh token that lasts 6 months, so the server refreshes a token in the 5 minutes before it expires and stores the new pair. A failed refresh, or revoking the app on GitHub, makes tools tell the agent to stop and ask the user to reconnect.
- Hosted on the owner's Cloudflare account, Workers Paid. `[settled]` 2026-11-30
- Served at `https://mcp.earlydays.dev/mcp`. The bare `earlydays.dev` is kept for the web app; `days.dev` is reserved as a short link. `[settled]` 2026-12-01
- Proven in production on 2026-12-01: Claude Code signed in at `mcp.earlydays.dev`, and `find_software` with 6 phrasings ran 24 searches and scored 150 of 1,327 candidates. A Worker deployed while the account was on Workers Free kept the 50-call limit after the upgrade; redeploying fixed it.
- Proven end to end locally on 2026-11-30: Claude Code in a VS Code dev container → consent page → GitHub sign-in → token → `find_software` answered in 22 s, star histories cached in KV. The redirect back into the dev container worked.
- `[open]`, lower priority: a sign-in path for clients that can't receive a browser redirect (plain SSH, CI). Accepting a raw GitHub token is outside the MCP auth spec; the usual answer is a key minted on our site after GitHub sign-in. Build only if someone hits it.

The web app shows a few pre-built niches from cache without sign-in. Searching needs GitHub sign-in, so each search uses the visitor's own rate limits. `[settled]` 2026-11-30

Web design, agreed 2026-12-01 (the approved mock-up is the reference; its source lives outside the repo until `web/` is built). `[settled]`
- Landing: headline, an animated agent session showing earlydays answering a normal question, then "Add it to your agent" with a tab per app (Claude Code, Claude, Codex, Cursor, VS Code, other), then Discover.
- Discover: one search box (the server expands the words into phrasings), and tabs of curated categories. Each category is a hand-picked repo list kept in the repo (`packages/engine/src/presets.ts`), measured daily, so no off-topic repos.
- Every result carries 180 days of daily stars for the charts (engine option `dailyDays`), a shape label (new / taking off / peaked in <month> / steady) and the two-day-spike flag.
- Signed-out search opens a dialog: sign in and search, or ask your agent.
- `[settled]` 2026-12-02 Every finished search is saved at `/s/<search>` (KV, 90 days, `noindex`) and opens without sign-in. Opening one measured before today queues it; an hourly cron re-measures up to 10 queued searches with `GITHUB_SERVER_TOKEN` (`mcp/src/web.ts` `refreshSavedSearches`). Each GitHub account gets 30 searches a day.
- `[settled]` 2026-12-02 Off-topic results are set aside, not hidden: Workers AI (Llama 3.3 70B) reads each search's final 30 results and flags clear mismatches, shown in a collapsed list with "Put it back" (`mcp/src/ai.ts`). Spend stays inside the free allowance: a KV counter of reported neurons stops AI at 9,000 a day, 5,000 for background refreshes. Smaller models and embeddings were tried on all 150 candidates and dropped real matches.
- `[settled]` 2026-12-02 Website analytics: silo-analytics (CDN v2.2.1, write key `earlydaysdev`), page views plus the events in the `track` object in `web/public/index.html`. No identify, no usernames. MCP usage is the `[tool]` lines in the Worker logs (`task mcp:logs`).
- `[settled]` 2026-12-06 Owner emails through CD2 from `notify.theadpharm.com` (`mcp/src/notify.ts`): one email the first time a GitHub account signs in (`user:<id>` KV key), and a digest every Monday 13:00 UTC of the past week's users, search counts and `find_software` queries, skipped when there was no activity. The recipient is the `NOTIFY_EMAIL` secret, kept out of this public repo.
- `[settled]` 2026-12-02 Crawlers: our `web/public/robots.txt` allows everything but `/api/` and `/auth/`; Cloudflare's managed robots.txt and its AI training and AI assistant rules are off for the zone. `llms.txt`, Open Graph tags and `og.png` are in `web/public/`.
- `[settled]` 2026-12-02 Pages Google can rank: the Worker fills `/`, `/c/<category>` and `/s/<search>` with their title, description, canonical, ItemList JSON-LD and the ranked list before sending them (`mcp/src/pages.ts`, HTMLRewriter). A category's key is its URL slug (`packages/engine/src/presets.ts`). A saved search is indexable only while the AI judges the query a kind of software, it has at least 10 on-topic projects and it was measured in the last 7 days; indexable ones get an `index:<slug>` KV key that `/sitemap.xml` lists.
- Look: cartoon sky and grass, Grandstander display type with a ring-of-shadows outline, Nunito body, the rising-star logo (frameless next to the wordmark, flat sky tile alone).
- `[settled]` Pre-built categories refresh daily (cron, `mcp/src/web.ts` `refreshPresets`) with `GITHUB_SERVER_TOKEN`, a fine-grained token with no permissions. `[settled]` Web sign-in reuses the MCP's GitHub OAuth App with a second redirect URI, `https://earlydays.dev/auth/callback`; sessions live in `CACHE_KV` behind an HttpOnly cookie.

## Open source hygiene

Before the first public push:
- Name `earlydays-trends`, MIT licence, owned by the `benhonda` GitHub account. `[settled]` 2026-11-30
- Work context stays out: `.gitignore` excludes `_sources/` and `.devcontainer/`. `[settled]`
- Secret scanning: `.github/workflows/gitleaks.yml` fails on a leak. `[settled]`
- Issues only: `.github/ISSUE_TEMPLATE/`, `CONTRIBUTING.md`. PRs restricted to collaborators in the repo's GitHub settings. `[settled]`

## Build order (hardest first)

1. **Ranking engine, against real GitHub.** Steps 1–7 above in `src/scout.ts`, run with `task scout -- <phrasings…>`. Judge it by hand on 4 niches where we know the answer: local speech-to-text apps, self-hosted notes, TypeScript ORMs, terminal coding agents. This is the part most likely to be wrong; everything else is plumbing.
2. **MCP Worker with GitHub sign-in**, deployed, used from Claude Code on the same niches.
3. **Web app** on the same engine.
4. **Flags tuned** on collected examples.

Repo hygiene (above) lands before anything is pushed.

## Hard parts (named so they can't hide)

- Whether ranking quality is good enough for an agent to trust. Step 1 results, 2026-11-30:
  - Focused niches work: speech-to-text, self-hosted notes and TypeScript ORMs all surfaced the known players, ranked sensibly, alongside real prospects.
  - **Crowded, hot niches flood.** "Coding agent" matched repos *for* coding agents (skills, plugins), which gain more stars than the agents themselves: codex, claude-code and opencode ranked 25–43 of 50. Precise phrasings lifted codex and claude-code to 10–11 but dropped opencode, because each extra word narrows GitHub's match. `[open]` my pick: larger `limit` (50) in crowded niches, plus tool instructions telling the agent to send one broad and several precise phrasings and filter on descriptions.
  - Search rate limit: one request uses 16–20 of the 30 searches allowed per minute. The client now waits for the window to reset (≤65 s) instead of failing.
  - Farm-looking cases for tuning flags: `morluto/rea` (484,680 stars), `ccch1mneyyy/dsh-Go` (+32k in a month, 1 contributor).
- Old repos that suddenly take off again rank low on stars-per-month in the pre-cut. `[open]`
- Search can't tell speech-to-text from text-to-speech; the agent must filter on descriptions. Fine for agents, weak for the web app's search box. `[open]`
- Rate limits per user if one request needs ~20 searches. `[open]`
