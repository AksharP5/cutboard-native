import { expect, test } from "bun:test";
import { NativeLaser } from "../engine/laser";

test("native laser uses upstream outlines, decays, and clears ended paths", () => {
  let now = 0;
  const laser = new NativeLaser(() => now);
  laser.start(20, 30);
  for (let i = 1; i <= 12; i++) { now += 10; laser.add(20 + i * 4, 30 + i); }
  const frame = laser.frame(1);
  expect(frame.active).toBe(true);
  expect(frame.outlines[0]!.length).toBeGreaterThan(4);
  expect(frame.outlines.flat(2).every(Number.isFinite)).toBe(true);
  laser.end();
  now += 1001;
  expect(laser.frame(1)).toEqual({ active: false, outlines: [] });
  laser.start(0, 0); laser.add(30, 40); laser.clear();
  expect(laser.frame(2)).toEqual({ active: false, outlines: [] });
});
