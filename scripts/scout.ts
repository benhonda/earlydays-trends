import { parseArgs } from "node:util";
import { findRising, measureRepos, starHistory, type RepoMomentum } from "../src/engine";
import { createGitHub } from "../src/github";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    period: { type: "string" },
    language: { type: "string" },
    age: { type: "string" },
    "min-stars": { type: "string" },
    limit: { type: "string" },
    days: { type: "string" },
    json: { type: "boolean", default: false },
  },
});

const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error("GITHUB_TOKEN is not set. Run through `task scout`, which reads it from `gh auth token`.");
const github = createGitHub(token);
const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
const [command, ...args] = positionals;

const table = (rows: RepoMomentum[]) =>
  console.table(
    rows.map((r) => ({
      repo: r.name,
      gained: r.gained,
      prev: r.gainedPrevious,
      stars: r.stars,
      stage: r.stage,
      peak2d: r.peakTwoDayShare,
      forks: r.forks,
      contrib: r.contributors,
      about: (r.description ?? "").slice(0, 50),
    })),
  );

switch (command) {
  case "find": {
    const report = await findRising(github, {
      queries: args,
      period: values.period,
      language: values.language,
      age: values.age,
      minStars: num(values["min-stars"]),
      limit: num(values.limit),
    });
    if (values.json) {
      print(report);
      break;
    }
    console.log(
      `${report.period.from} → ${report.period.to} · ${report.searches} searches · ${report.candidatesFound} found · ${report.candidatesScored} scored` +
        (report.skipped.length ? ` · skipped ${report.skipped.join(", ")}` : ""),
    );
    table(report.results);
    break;
  }
  case "measure": {
    const report = await measureRepos(github, { repos: args, period: values.period });
    if (values.json) {
      print(report);
      break;
    }
    console.log(`${report.period.from} → ${report.period.to}` + (report.notFound.length ? ` · not found ${report.notFound.join(", ")}` : ""));
    table(report.results);
    break;
  }
  case "history":
    print(await starHistory(github, { repo: args[0], days: num(values.days) }));
    break;
  default:
    throw new Error("Usage: task scout -- find|measure|history <args…>");
}

function print(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}
