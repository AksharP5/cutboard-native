/** `Math` to the last bit. Run it with `oracle/v8.ts`: the engine is what is being recorded. */
import { rng, writeFixture } from "./fixture";

const r = rng(20261225);
const bits = new DataView(new ArrayBuffer(8));
/** All 64 bits as hexadecimal, since JSON has neither `-0` nor infinities. */
const hex = (value: number) => (bits.setFloat64(0, value), bits.getBigUint64(0).toString(16).padStart(16, "0"));
const fromBits = (high: number, low: number) => (bits.setUint32(0, high), bits.setUint32(4, low), bits.getFloat64(0));
const step = (x: number, by: bigint) => (bits.setFloat64(0, x), bits.setBigUint64(0, bits.getBigUint64(0) + by), bits.getFloat64(0));

const word = () => Math.floor(r.next() * 2 ** 32);
/** Any double at all, from the smallest to the largest. */
const wild = () => fromBits(word(), word());
const spread = (from: number, to: number) => (r.next() < 0.5 ? -1 : 1) * 2 ** r.range(from, to);
const edges = [0, -0, 1, -1, 0.5, 2, 1e-5, 5e-324, 2 ** -1022, 2 ** -27, 2 ** -26, Number.EPSILON, 2 ** 53, 1e5, 1e22, 1e300, Number.MAX_VALUE, Infinity, -Infinity, NaN];
/** The doubles around multiples of an eighth of a turn, where the result is nearly 0 or nearly 1. */
const turns = Array.from({ length: 65 }, (_, i) => (i - 32) * (Math.PI / 4)).flatMap(x => (x ? [step(x, -1n), x, step(x, 1n)] : [x]));
/** What `x` can be near a boundary of the tables a port may use. */
const steps = Array.from({ length: 129 }, (_, i) => (i / 64) * (i % 2 ? 1 : -1));

const angles = [
  ...edges, ...turns, ...steps, 5.319372648326541e255, 6381956970095103 * 2 ** 797,
  ...Array.from({ length: 700 }, () => r.range(-7, 7)), ...Array.from({ length: 300 }, () => r.range(-1e5, 1e5)),
  ...Array.from({ length: 250 }, () => spread(-60, 60)), ...Array.from({ length: 250 }, wild),
];
const units = [...edges, ...steps, ...Array.from({ length: 600 }, () => r.range(-1, 1)), ...Array.from({ length: 200 }, () => spread(-40, 0)), ...Array.from({ length: 200 }, () => 1 - 2 ** r.range(-52, -1))];
const pairs = [
  ...edges.flatMap(a => edges.map(b => [a, b])),
  ...Array.from({ length: 900 }, () => [r.range(-1000, 1000), r.range(-1000, 1000)]),
  ...Array.from({ length: 200 }, () => [r.int(-40, 40), r.int(-40, 40)]),
  ...Array.from({ length: 300 }, () => [spread(-60, 60), spread(-60, 60)]), ...Array.from({ length: 200 }, () => [wild(), wild()]),
] as [number, number][];
const one = (inputs: number[], f: (x: number) => number) => inputs.map(x => [hex(x), hex(f(x))]);
const two = (inputs: [number, number][], f: (a: number, b: number) => number) => inputs.map(([a, b]) => [hex(a), hex(b), hex(f(a, b))]);
writeFixture("geo", "maths", {
  sin: one(angles, Math.sin), cos: one(angles, Math.cos), tan: one(angles, Math.tan), 
  // Chrome's `atan` misses the nearest double about once in a thousand times, where its `atan2` does not.
  atan: one(angles.filter(x => Object.is(Math.atan(x), Math.atan2(x, 1))), Math.atan),
  asin: one(units, Math.asin), acos: one(units, Math.acos),
  atan2: two(pairs, Math.atan2), hypot: two(pairs, Math.hypot),
});
