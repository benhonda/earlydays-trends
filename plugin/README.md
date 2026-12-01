# earlydays

Ask Claude for an app, a tool or a library the way you normally would, for example "I'm looking for a private voice to text app for my computer". Before it recommends anything, Claude checks what people are adopting right now, measured live from GitHub star history, so you hear about the current options and not last year's.

## Use it

1. Add the plugin.
2. Open its **Connectors** tab and connect **earlydays-trends**. You sign in with GitHub once; it requests no permissions.
3. Ask for software as usual. You never need to mention earlydays.

In Claude Code:

```
/plugin install earlydays --marketplace benhonda/earlydays-trends
```

## Data

The connector at `mcp.earlydays.dev` sends your search phrasings to GitHub's API using your own GitHub sign-in, and returns public repository numbers. It stores nothing about you beyond the sign-in itself.

Source and issues: https://github.com/benhonda/earlydays-trends
