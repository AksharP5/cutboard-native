/**
 * Random editing sessions on upstream's `Store` and `History`: what changed in each step and digests of the scene,
 * the observed state and both stacks after it. `bun --tsconfig-override=oracle/tsconfig.json oracle/history.ts`;
 * `--show <session> <step>` prints the texts behind the digests instead.
 */
import "./history/upstream-hooks";
import { writeFixture } from "./fixture";

const problems = new Map<string, number>();
console.error = (message: string, error?: unknown) => {
  const text = `${message} ${error instanceof Error ? error.stack?.split("\n").slice(0, 4).join(" / ") : ""}`;
  problems.set(text, (problems.get(text) ?? 0) + 1);
};

const { randomSession } = await import("./history/random");
const SESSIONS = Number(process.env.SESSIONS ?? 780);
const FIRST = Number(process.env.FIRST ?? 0);
const FILES = 3;

const [flag, session, step] = process.argv.slice(2);
if (flag === "--show") {
  const doc = randomSession(Number(session));
  const texts = doc.texts[Number(step)]!;
  console.log(JSON.stringify(doc.steps[Number(step)]));
  for (const [name, text] of Object.entries(texts)) console.log(`== ${name}\n${text}`);
} else {
  const sessions = Array.from({ length: SESSIONS }, (_, seed) => {
    const doc = randomSession(FIRST + seed);
    return [doc.observed ? 1 : 0, doc.steps];
  });
  for (let i = 0; i < FILES; i++) writeFixture("history", `sessions-${i}`, sessions.filter((_, seed) => seed % FILES === i));
  for (const [text, count] of problems) console.log(count, text);
}
