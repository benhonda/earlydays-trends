import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import {
  FindRisingInput,
  GitHubError,
  MeasureReposInput,
  StarHistoryInput,
  createGitHub,
  findRising,
  measureRepos,
  starHistory,
  type GitHub,
} from "@earlydays/engine";
import { Props, authHandler } from "./auth";
import { kvDailyCache } from "./cache";
import { handleWeb, refreshPresets } from "./web";

const INSTRUCTIONS = `earlydays-trends measures which open source repos are gaining GitHub stars, so you can answer "what's popular and current for X" from live data instead of memory.

When to use it: any time the user is choosing software, even if they never mention earlydays. "What's the best X", "is there a good app for Y", "alternatives to Z", "what are people using for W", or before you recommend or install an open source tool or library. Check earlydays first or alongside web search: your training data and most web pages lag; this is measured today.

Tools:
- find_rising: discover repos in a niche, ranked by stars gained in the period.
- measure_repos: live numbers for repos you already know of (from memory, the user, or a web search).
- star_history: daily stars for one repo, to inspect a spike.

How search behaves:
- queries are GitHub word searches, not meaning. Each phrasing is searched separately and the results merged. Send one broad phrasing plus several precise ones, and topic:x where a GitHub topic fits.
- Results include adjacent repos (e.g. text-to-speech when you asked for speech-to-text, or skills built for coding agents when you asked for coding agents). Filter on description and topics before answering.
- Crowded niches: raise limit, narrow the phrasings, or name the well-known tools in measure_repos and compare.
- Each find_rising call uses most of the user's GitHub search budget for a minute; it may pause up to a minute when the budget is spent.

Reading the numbers:
- gained = stars in the period; gainedPrevious = the period before. stage new = repo under a year old.
- Stars can be bought. Weigh peakTwoDayShare (near 1 = a burst), and forks, watchers and contributors that look thin for the star count. No single number proves anything; say what you see.`;

function github(): GitHub {
  const props = Props.parse(getMcpAuthContext()?.props);
  return createGitHub(props.githubToken, kvDailyCache(env.CACHE_KV));
}

async function respond(run: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] };
  } catch (error) {
    if (error instanceof GitHubError) {
      const text =
        error.status === 401
          ? "GitHub rejected the token: access to earlydays-trends was revoked on GitHub. Reconnect the earlydays-trends MCP server to sign in again."
          : error.message;
      return { content: [{ type: "text" as const, text }], isError: true };
    }
    throw error;
  }
}

function createServer() {
  const server = new McpServer({ name: "earlydays-trends", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  const annotations = { readOnlyHint: true, openWorldHint: true };

  server.registerTool(
    "find_rising",
    {
      description:
        "Use whenever someone is choosing open source software: \"what's the best X\", \"is there a good app for Y\", \"alternatives to Z\", \"what are people using for W\", even if they never mention earlydays. Returns live GitHub adoption for that category: repos ranked by stars gained this week, month or quarter, with growth and backing numbers. Call it before or alongside web search, since web pages and training data lag. Pass 1-6 phrasings of the category.",
      inputSchema: FindRisingInput,
      annotations,
    },
    (input) => respond(() => findRising(github(), input)),
  );
  server.registerTool(
    "measure_repos",
    {
      description:
        "Use before recommending specific open source projects (owner/name), e.g. ones you know of or found by web search, to check they are still active and growing. Returns stars gained this period vs the period before, plus forks, contributors and watchers.",
      inputSchema: MeasureReposInput,
      annotations,
    },
    (input) => respond(() => measureRepos(github(), input)),
  );
  server.registerTool(
    "star_history",
    {
      description: "Use when a repo's growth looks sudden or suspicious: daily new stars over the last N days, oldest first.",
      inputSchema: StarHistoryInput,
      annotations,
    },
    (input) => respond(() => starHistory(github(), input)),
  );
  return server;
}

const mcpHandler = createMcpHandler(createServer);

const provider = new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: {
    fetch(request: Request, env: Env, ctx: ExecutionContext) {
      return mcpHandler(request, env, ctx);
    },
  },
  defaultHandler: authHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  clientIdMetadataDocumentEnabled: true,
  resourceMetadata: { resource: env.MCP_RESOURCE },
  accessTokenTTL: 3600,
  refreshTokenTTL: 30 * 86400,
  refreshTokenIdleTTL: 30 * 86400,
});

const MCP_PATHS = new Set(["/mcp", "/authorize", "/token", "/register", "/callback"]);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const forMcp = url.hostname.startsWith("mcp.") || MCP_PATHS.has(url.pathname) || url.pathname.startsWith("/.well-known/");
    return forMcp ? provider.fetch(request, env, ctx) : handleWeb(request, env, ctx);
  },
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(refreshPresets(env));
  },
} satisfies ExportedHandler<Env>;
