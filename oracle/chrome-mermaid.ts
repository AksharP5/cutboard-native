// What upstream's Mermaid dialog says about definitions with mistakes, and what it would try instead of them.
// Run: bun --tsconfig-override=oracle/tsconfig.json oracle/chrome-mermaid.ts
import { rng, writeFixture } from "./fixture";
import {
  formatMermaidParseErrorMessage, getMermaidErrorLineNumber, getMermaidSyntaxErrorGuidance, isMermaidAutoFixableError, isMermaidCaretLine,
} from "@excalidraw/excalidraw/components/TTDDialog/utils/mermaidError";
import { getMermaidAutoFixCandidates } from "@excalidraw/excalidraw/components/TTDDialog/utils/mermaidAutoFix";

const definitions = [
  "flowchart TD\n  A[Christmas] -->|Get money| B(Go shopping)\n  B --> C{Let me think}\n  C -->|One| D[Laptop]\n  C -->|Two| E[iPhone]",
  "flowchart TD\n A[Start --> B",
  'graph LR\n  A[Process (main)] --> B{Valid (yes/no)?}\n  B --> C(Retry [x])\n  C -> D["x -> y"]x',
  "flowchart XY\n  subgraph S\n    direction td\n    A --> end\n    direction up\n  end --> B\n\n  C -->|text|> D",
  "graph TD\nsubgraph A\n  A1[Start]\n  subgraph B\n    B1 --> B2]\n  C --> D",
  "flowchart lr\n  A[“Smart”] -.-> B[‘single’]\n  B ==> C((round))\n  C --x D{a}}",
  "%% a comment\n\nsequenceDiagram LR\n  participant QA\n  activate QA\n  QA->>QA: Verifies\n  deactivate QA\n  deactivate QA %% twice\n  loop Every day\n    Alice->>Bob hi there\n  Alice-->>Bob: bye",
  "sequenceDiagram\n  direction LR\n  par one\n    A->>B: x\n  and two\n    A-)B y z",
  "classDiagram LR\n  class Animal {\n    +int age\n    +run()\n  Animal <|-- Duck\n  class Duck{\n    +swim()\n  }",
  "classDiagram direction td\n    Animal <|-- Duck",
  "stateDiagram-v2\n  [*] -> Idle : go -> stop\n  state Big {\n    direction LR\n    a -> b\n  Idle --> [*]",
  "---\ntitle: States\n---\n%% x\nstateDiagram-v2 direction LR\n  state Big {\n    direction TB\n  }\n  [*] --> Idle",
  "erDiagram direction BT\n  CUSTOMER ||--o{ ORDER places\n  CUSTOMER {\n    string name\n  ORDER ||..|{ ITEM : has",
  "flowchar TD\n  A --> B", "sequencediagam\n  A->>B: x", "A --> B\n B --> C", "Alice->>Bob: hi", "hello world", "  clasDiagram\n  A <|-- B",
  "pie title Pets\n  \"Dogs\" : 386", "", "   \n%% only a comment", "---\nno end", "graph\r\n  A[x --> B\r\n  B -> C\r\n",
  "sequenceDiagram\n  participant A.b\n  deactivate A.b\n  activate A.b\n  deactivate A.b\n",
];
const tokens = ["'SQE', got 'PS'", "'SEMI', got 'NODE_STRING'", "'SQE', got 'end'", "'end', got 'SQS'", "'SEMI', 'NEWLINE', 'EOF', got 'MINUS'", "'ID'"];
const { int, pick } = rng(20261225);
const messageFor = (text: string) => {
  const lines = text.split(/\r?\n/);
  const line = int(0, lines.length + 1);
  const shown = lines[line - 1] ?? "";
  const place = `${shown}\n${"-".repeat(int(1, 20))}^`;
  switch (int(0, 9)) {
    case 0: return `Lexical error on line ${line}. Unrecognized text.\n${place}`;
    case 1: return "No diagram type detected for the given text.";
    case 2: return `Trying to inactivate an inactive participant (${pick(["QA", "A.b", " A ", "nobody"])})`;
    case 3: return pick(["Something else went wrong", `Line ${line}: nope`, "parse ERROR ON LINE 2: x\n  Expecting nothing"]);
    default: return `Parse error on line ${line}:\n${place}\nExpecting ${pick(tokens)}`;
  }
};
const marks = [..."[](){}<>-=|\"'.:; \n“", "end", "->", "direction LR", "\n  end", "\n}", "é", "\r\n"];
const broken = (text: string) => {
  let s = text;
  for (let n = int(1, 3); n > 0; n--) {
    const at = int(0, s.length);
    s = int(0, 1) ? s.slice(0, at) + s.slice(at + int(1, 4)) : s.slice(0, at) + pick(marks) + s.slice(at);
  }
  return s.isWellFormed() ? s : text;
};
const record = (text: string, message: string) => ({
  text, message,
  fixable: isMermaidAutoFixableError(message),
  line: getMermaidErrorLineNumber(message, text),
  guidance: getMermaidSyntaxErrorGuidance(message, text),
  short: formatMermaidParseErrorMessage(message),
  carets: message.split(/\r?\n/).map(isMermaidCaretLine),
  fixes: getMermaidAutoFixCandidates(text, message),
});
const cases = [
  ...definitions.flatMap((text) => Array.from({ length: 6 }, () => record(text, messageFor(text)))),
  ...Array.from({ length: 260 }, () => { const text = broken(pick(definitions)); return record(text, messageFor(text)); }),
];
console.log(cases.length, cases.reduce((n, c) => n + c.fixes.length, 0));
writeFixture("chrome", "mermaid_mistakes", cases);
