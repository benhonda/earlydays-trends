import { z } from "zod";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_RESULTS = 30;
const MAX_DESCRIPTION = 200;
const MAX_OUTPUT_TOKENS = 120;
const WORST_CASE_NEURONS = 120;

export const DAILY_NEURON_CAP = 9000;
export const BACKGROUND_NEURON_CAP = 5000;

type Result = { name: string; description: string | null };

const Reply = z.object({
  response: z.unknown().optional(),
  choices: z.array(z.object({ message: z.object({ content: z.unknown() }) })).optional(),
  usage: z.object({ neurons: z.number().optional() }).optional(),
});
const Verdict = z.object({ category: z.boolean(), off: z.array(z.number().int()) });

export type Check = { offTopic: string[]; isCategory: boolean | null };
const SKIPPED: Check = { offTopic: [], isCategory: null };

const SYSTEM = `You check GitHub search results for someone shopping for software. Some results only share words with the request and are a different kind of thing.
Reply with JSON only, in this shape: {"category": true or false, "off": [numbers]}.
"category" is true when the request names a kind of software someone might choose, such as "vector database" or "note-taking app". It is false for a person's name, a single product's name, spam, or anything that is not a kind of software.
Put a number in "off" only when that project is clearly NOT the kind of software requested: a tutorial or course, an awesome-list, a different product category, a demo, or an unrelated app.
Projects that are the requested kind of software, or could reasonably be used for it, are NOT off. Most results are usually fine; "off" is often short or empty.`;

const budgetKey = () => `ai:neurons:${new Date().toISOString().slice(0, 10)}`;

async function spentToday(kv: KVNamespace): Promise<number> {
  return Number((await kv.get(budgetKey())) ?? 0);
}

async function spend(kv: KVNamespace, neurons: number): Promise<void> {
  await kv.put(budgetKey(), String(Math.ceil((await spentToday(kv)) + neurons)), { expirationTtl: 2 * 86400 });
}

function readVerdict(content: unknown): z.infer<typeof Verdict> | null {
  const value = typeof content === "string" ? safeJson(content.match(/\{[\s\S]*\}/)?.[0]) : content;
  const parsed = Verdict.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function safeJson(text: string | undefined): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** Which results are clearly a different kind of software, and whether the query names a kind of software at all. */
export async function checkResults(env: Env, query: string, results: Result[], cap: number): Promise<Check> {
  if ((await spentToday(env.CACHE_KV)) + WORST_CASE_NEURONS > cap) {
    console.log(`[ai] SKIPPED daily budget reached`);
    return SKIPPED;
  }
  const checked = results.slice(0, MAX_RESULTS);
  const list = checked.map((r, i) => `${i + 1}. ${r.name}: ${(r.description ?? "").slice(0, MAX_DESCRIPTION)}`).join("\n");
  try {
    const raw = await env.AI.run(MODEL, {
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: `Request: ${query}\n\nResults:\n${list}` },
      ],
      max_tokens: MAX_OUTPUT_TOKENS,
      temperature: 0,
    });
    const reply = Reply.parse(raw);
    await spend(env.CACHE_KV, reply.usage?.neurons ?? WORST_CASE_NEURONS);
    const verdict = readVerdict(reply.response ?? reply.choices?.[0]?.message.content);
    if (!verdict) {
      console.log(`[ai] UNREADABLE reply, keeping every result: ${JSON.stringify(raw).slice(0, 300)}`);
      return SKIPPED;
    }
    const offTopic = verdict.off.flatMap((n) => checked[n - 1]?.name ?? []);
    console.log(`[ai] OK ${offTopic.length} of ${checked.length} off-topic for "${query}", category=${verdict.category}`);
    return { offTopic, isCategory: verdict.category };
  } catch (error) {
    await spend(env.CACHE_KV, WORST_CASE_NEURONS);
    console.log(`[ai] FAILED ${error instanceof Error ? error.message : String(error)}, keeping every result`);
    return SKIPPED;
  }
}
