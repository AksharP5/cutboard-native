// Run: bun --tsconfig-override=oracle/tsconfig.json oracle/widget-code.ts
import { writeFixture } from "./fixture";
import { runPage } from "./render-browser";
import type { Example } from "./widget-code-page";

// ^ is the anchor, @ is the caret. The markers are removed before mounting.
const examples: Example[] = [
  ["flowchart LR\n  A^@-->B\n  B-->C", "alt+ArrowDown", "alt+ArrowDown", "alt+ArrowUp", "ctrl+z", "ctrl+shift+z"],
  ["A\n^β\n東京\n@D", "alt+ArrowUp", "alt+ArrowDown", "alt+ArrowDown"],
  ["^@A\nB", "alt+ArrowUp", "alt+shift+ArrowUp", "alt+shift+ArrowDown", "ctrl+z"],
  ["x\n  @a\n\n  b^\nend", "alt+shift+ArrowDown", "alt+ArrowUp", "ctrl+z", "ctrl+z"],
  ["^A\nB\n@C", "alt+shift+ArrowUp", "alt+l", "alt+shift+ArrowDown"],
  ["graph TD\n^   A-->B\n B-->C\n@C-->D", "ctrl+[", "ctrl+]", "ctrl+z", "ctrl+shift+z"],
  ["first\n  @  x\n\n\t^y", "ctrl+]", "ctrl+[", "ctrl+["],
  ["  ^@a\nb\n", "alt+l", "ctrl+]", "alt+ArrowDown", "ctrl+shift+k", "ctrl+z"],
  ["A\n\n^@", "alt+shift+ArrowUp", "alt+ArrowUp", "ctrl+]", "ctrl+["],
  ["one\nt^@wo\nthree", "ctrl+shift+k", "ctrl+shift+k", "ctrl+shift+k", "ctrl+z"],
  ["fl^@owchart LR\n  A-->B", "ctrl+shift+k", "ctrl+z", "ctrl+/"],
  ["a\nb@b\nc^c\ndddd", "ctrl+shift+k", "ctrl+z", "alt+l"],
  ["  A-->B^@ ", "Enter", "ctrl+z"],
  [" \t^@A-->B", "Enter"],
  ["  A[^@]", "Enter", "ctrl+z", "ctrl+shift+z"],
  ["    ^@    A", "Enter", "ctrl+z"],
  ["  f@oo\n    ba^r", "Enter", "ctrl+z"],
  ["abc\n ^@ d", "ctrl+]", "ctrl+z", "ctrl+shift+z"],
  ["abc\n ^@ d", "ctrl+]", "ctrl+z", "ctrl+y"],
  ["\t^@abc\n  d", "ctrl+[", "ctrl+[", "ctrl+z"],
  ["  ab\n\n^\n@C", "alt+shift+ArrowUp", "alt+ArrowDown", "ctrl+z", "ctrl+shift+z"],
  ["^ab\nc@d", "alt+shift+ArrowDown", "ctrl+shift+k", "ctrl+z", "ctrl+shift+z"],
  ["ab^@c\n\t\tX", "ctrl+shift+k", "alt+shift+ArrowUp", "ctrl+shift+k"],
  ["  @abc^\nx", "ctrl+shift+k", "alt+l", "ctrl+z", "ctrl+shift+z"],
  ["  a\n ^@ b", "Enter", "ctrl+]", "ctrl+[", "ctrl+z", "ctrl+z", "ctrl+shift+z", "ctrl+shift+z"],
  ["ab@c\n^", "alt+shift+ArrowDown", "alt+ArrowUp", "ctrl+shift+k", "ctrl+z", "ctrl+shift+z"],
];
writeFixture("widget", "code", await runPage("widget-code-page.tsx", examples));
