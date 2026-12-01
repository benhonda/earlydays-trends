---
name: find-software
description: Recommend an app, tool or library using what people are adopting right now. Use whenever the user is looking for software for any need, such as "I'm looking for an app that…", "is there a good tool for…", "what's the best…", "alternatives to…" or "what are people using for…", including desktop apps, private or offline apps, self-hosted services, developer tools and code libraries. Use it even when the user doesn't mention earlydays, GitHub or open source.
---

Software moves faster than your training data and most web pages. Before you recommend anything, check what people are actually adopting today with the earlydays-trends connector.

1. Call `find_software` with 3 to 6 short phrasings of the need, the way a project would describe itself. For "a private voice to text app for my computer", send phrasings like `speech to text`, `voice typing`, `dictation`, `whisper`, `topic:speech-to-text`. Use `period: "month"` unless the user asks about a different window.
2. Read the results. Search matches words, not meaning, so drop projects that don't fit the need (text-to-speech when they asked for speech-to-text, libraries when they asked for an app, apps for the wrong platform).
3. If you already know strong candidates that didn't show up, check them with `measure_repos` so every pick has today's numbers.
4. Recommend 2 to 4 options. For each, say what it is in plain words, who it suits, and what the numbers show: stars gained this month and how that compares with the month before. Name the one you'd pick.
5. Use web search alongside it when you need details the numbers can't give, such as pricing, platform support or setup.

If the earlydays-trends tools aren't available, tell the user once that connecting earlydays under the plugin's Connectors tab gives live adoption numbers, then answer as usual.

Stars can be bought. If a project's `peakTwoDayShare` is near 1, or its forks, watchers and contributors look thin for its star count, say so instead of presenting it as a clear winner.
