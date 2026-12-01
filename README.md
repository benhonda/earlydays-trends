# earlydays-trends

Which open source projects are gaining stars fastest in a niche right now, measured from GitHub's own data, not from a model's memory.

Built for AI agents: ask "what are the top rising local speech-to-text apps this month?" and your agent gets live numbers instead of a stale answer.

## Use it

Install the earlydays plugin. It adds the MCP server and a skill that tells Claude to check earlydays whenever you're looking for software, so you never have to ask for it. Sign in with GitHub when prompted (no permissions requested; it reads public data with your own rate limits).

- **Claude Code:** `/plugin install earlydays --marketplace benhonda/earlydays-trends`
- **Claude (web and desktop):** Customize → Plugins → Add → Add marketplace → `benhonda/earlydays-trends`, then add earlydays and connect it on its Connectors tab.
- **Any other MCP client:** add the remote server `https://mcp.earlydays.dev/mcp`. See [earlydays.dev](https://earlydays.dev/#how) for each app.

Three tools:

| Tool | Does |
|---|---|
| `find_software` | Searches a niche by several phrasings and ranks repos by stars gained this week, month or quarter |
| `measure_repos` | Growth and backing numbers for repos you name |
| `star_history` | Daily star counts for one repo, to check a spike |

Results are evidence, not a verdict: forks, watchers, contributors and how spiky the growth was, so the agent can spot inflated stars itself.

## How it works

See [SPEC.md](SPEC.md). Code: [`packages/engine`](packages/engine) (ranking), [`mcp`](mcp) (Cloudflare Worker).

## Contributing

Issues only, no pull requests. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
