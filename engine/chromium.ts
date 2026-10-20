/** Existing local layout host used by Mermaid import and browser reference tests. */
export function chromiumExecutable(): string | null {
  return Bun.which("chromium") ?? Bun.which("chromium-browser") ?? Bun.which("google-chrome");
}
