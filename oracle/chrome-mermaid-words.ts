// How upstream's Mermaid editor tells the words of a definition apart, for their colors.
// Run: bun --tsconfig-override=oracle/tsconfig.json oracle/chrome-mermaid-words.ts
import { writeFixture } from "./fixture";
import { mermaidLite } from "@excalidraw/excalidraw/components/TTDDialog/mermaid-lang-lite";

const texts: string[] = [
  ...new Set((await Bun.file(new URL("../app/chrome/fixtures/mermaid_mistakes.json", import.meta.url)).json() as { text: string }[]).map((c) => c.text.replaceAll("\r\n", "\n"))),
  'graph TB\n A["a \\" b"] ===> B("open\n C <--ox D %% later\n E..F x==y 12.5 3. .5 -->|a;b,c:d| é中 G',
  "FLOWCHART td\n styles end_ endless gantt-chart SubGraph 1a a1 <|-- x> o<o %%\n",
];
const wordsOf = (text: string) => {
  const words: [string, string][] = [];
  let end = -1;
  mermaidLite().parser.parse(text).iterate({
    enter: ({ name, from, to, node }) => {
      if (node.firstChild || from === to || name === "Document") return;
      const last = words.at(-1);
      if (last && end === from && last[1] === name) last[0] += text.slice(from, to);
      else words.push([text.slice(from, to), name]);
      end = to;
    },
  });
  return words;
};
writeFixture("chrome", "mermaid_words", texts.map((text) => ({ text, words: wordsOf(text) })));
