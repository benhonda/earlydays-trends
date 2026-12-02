export const PRESETS = [
  {
    key: "local-speech-to-text",
    title: "Local speech-to-text",
    blurb: "Dictation and transcription apps that run on your own computer.",
    repos: [
      "anomalyco/hex",
      "cjpais/Handy",
      "FrigadeHQ/yogurt",
      "OpenWhispr/openwhispr",
      "Zackriya-Solutions/meetily",
      "altic-dev/FluidVoice",
      "ACAne0320/Tomoru",
      "AGIHunt/blurt",
    ],
  },
  {
    key: "terminal-coding-agents",
    title: "Terminal coding agents",
    blurb: "AI agents that write code from your terminal.",
    repos: [
      "anomalyco/opencode",
      "openai/codex",
      "anthropics/claude-code",
      "google-gemini/gemini-cli",
      "cline/cline",
      "Aider-AI/aider",
      "charmbracelet/crush",
    ],
  },
  {
    key: "self-hosted-notes",
    title: "Self-hosted notes",
    blurb: "Note-taking and knowledge apps you can run yourself.",
    repos: [
      "toeverything/AFFiNE",
      "usememos/memos",
      "TriliumNext/Trilium",
      "siyuan-note/siyuan",
      "laurent22/joplin",
      "logseq/logseq",
      "outline/outline",
    ],
  },
  {
    key: "typescript-orms",
    title: "TypeScript ORMs",
    blurb: "Libraries for talking to SQL databases from TypeScript.",
    repos: [
      "drizzle-team/drizzle-orm",
      "prisma/orm",
      "kysely-org/kysely",
      "typeorm/typeorm",
      "mikro-orm/mikro-orm",
      "sequelize/sequelize",
    ],
  },
] as const satisfies readonly { key: string; title: string; blurb: string; repos: readonly string[] }[];

export type PresetKey = (typeof PRESETS)[number]["key"];
