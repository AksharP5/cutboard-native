import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

/** Deterministic inputs: every suite draws its cases from this so fixtures only change when upstream does. */
export function rng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    /** In place, and alike in every engine, unlike `sort` with a random comparator. */
    shuffle: <T>(items: T[]) => {
      for (let i = items.length - 1; i > 0; i--) {
        const k = Math.floor(next() * (i + 1));
        [items[i], items[k]] = [items[k]!, items[i]!];
      }
    },
    range: (min: number, max: number) => min + next() * (max - min),
    int: (min: number, max: number) => Math.floor(min + next() * (max - min + 1)),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
  };
}

/** Writes `app/<pkg>/fixtures/<suite>.json`, the file the Blood test reads back. */
export function writeFixture(pkg: string, suite: string, cases: unknown) {
  const path = resolve(root, "app", pkg, "fixtures", `${suite}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(cases) + "\n");
  console.log(path);
}
