import ts from "typescript";
import { createHash } from "node:crypto";

const sourcePath = new URL("../upstream/excalidraw/packages/excalidraw/components/CursorHint.tsx", import.meta.url);
const outputPath = new URL("../engine/cursor-hint-lifecycle.generated.ts", import.meta.url);
const constantNames = ["CURSOR_HINT_DURATION", "CURSOR_HINT_FADE_DURATION", "CURSOR_HINT_GAP"];

/** Extract the source effect at build time. Runtime code never parses or executes source strings. */
export function generateCursorHintLifecycle(source: string) {
  const file = ts.createSourceFile("CursorHint.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const constants = new Map<string, string>();
  let component: ts.ArrowFunction | undefined;
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const name = declaration.name.getText(file);
      if (constantNames.includes(name)) {
        if (!declaration.initializer || !ts.isNumericLiteral(declaration.initializer) || constants.has(name)) {
          throw new Error(`Upstream CursorHint ${name} must remain a unique numeric constant`);
        }
        constants.set(name, declaration.initializer.getText(file));
      }
      if (name === "CursorHint" && declaration.initializer && ts.isArrowFunction(declaration.initializer)) {
        component = declaration.initializer;
      }
    }
  }
  if (!component || constants.size !== constantNames.length) throw new Error("Upstream CursorHint component/constants changed");
  const effects: ts.ArrowFunction[] = [];
  const inspect = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "useEffect") {
      const callback = node.arguments[0];
      if (callback && ts.isArrowFunction(callback) && ts.isBlock(callback.body)) {
        const declarations = callback.body.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]);
        if (declarations.some(declaration => declaration.name.getText(file) === "fadeTimer")) {
          const dependencies = node.arguments[1];
          if (!dependencies || !ts.isArrayLiteralExpression(dependencies) || dependencies.elements.map(element => element.getText(file)).join(",") !== "nonce,setHint") {
            throw new Error("Upstream CursorHint lifecycle dependencies changed");
          }
          if (!declarations.some(declaration => declaration.name.getText(file) === "hideTimer")) throw new Error("Upstream CursorHint hide timer changed");
          effects.push(callback);
        }
      }
    }
    ts.forEachChild(node, inspect);
  };
  inspect(component.body);
  if (effects.length !== 1) throw new Error("Upstream CursorHint must have one identifiable fade/hide effect");
  const hash = createHash("sha256").update(source).digest("hex");
  return `// Generated from pinned components/CursorHint.tsx by scripts/cursor-hint-lifecycle.ts.\n// Source SHA-256: ${hash}\nimport { EVENT } from "@excalidraw/common";\n\n${constantNames.map(name => `export const ${name} = ${constants.get(name)};`).join("\n")}\n\nexport type CursorHintLifecycleHost<Timer> = {\n  window: {\n    setTimeout(callback: () => void, delay: number): Timer;\n    clearTimeout(timer: Timer): void;\n    addEventListener(type: string, listener: () => void, options?: AddEventListenerOptions): void;\n    removeEventListener(type: string, listener: () => void, options?: EventListenerOptions): void;\n  };\n  nonce: number | undefined;\n  setIsFadingOut(fading: boolean): void;\n  setHint(hint: null): void;\n};\n\nexport function startCursorHintLifecycle<Timer>({ window, nonce, setIsFadingOut, setHint }: CursorHintLifecycleHost<Timer>) {\n  const effect = ${effects[0]!.getText(file)};\n  return effect();\n}\n`;
}

if (import.meta.main) {
  const generated = generateCursorHintLifecycle(await Bun.file(sourcePath).text());
  if (Bun.argv.includes("--check")) {
    if (!await Bun.file(outputPath).exists() || await Bun.file(outputPath).text() !== generated) {
      throw new Error("Cursor-hint lifecycle is stale. Run bun scripts/cursor-hint-lifecycle.ts and review the source change.");
    }
  } else {
    await Bun.write(outputPath, generated);
  }
}
