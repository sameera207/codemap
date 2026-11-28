import { parse as parseYaml } from "yaml";

export const GENERATED_START = "<!-- portolan:generated:start -->";
export const GENERATED_END = "<!-- portolan:generated:end -->";

export interface MarkdownFile {
  frontmatter: Record<string, unknown> | undefined;
  /** Everything after the frontmatter. */
  body: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function splitFrontmatter(text: string): MarkdownFile {
  const m = FRONTMATTER.exec(text);
  if (!m) return { frontmatter: undefined, body: text };
  const data = parseYaml(m[1]) ?? {};
  if (typeof data !== "object" || Array.isArray(data)) {
    throw new Error("frontmatter must be a YAML mapping");
  }
  return { frontmatter: data as Record<string, unknown>, body: text.slice(m[0].length) };
}

/** The generated Mermaid source between the markers, or undefined if there is no block. */
export function extractGenerated(text: string): string | undefined {
  const start = text.indexOf(GENERATED_START);
  const end = text.indexOf(GENERATED_END);
  if (start < 0 || end < start) return undefined;
  return text.slice(start + GENERATED_START.length, end).trim();
}

export function generatedBlock(mermaid: string): string {
  return ["```mermaid", mermaid.trimEnd(), "```"].join("\n");
}

/**
 * Replace the generated block, preserving everything else. Appends a block if the file has none.
 */
export function replaceGenerated(text: string, block: string): string {
  const wrapped = `${GENERATED_START}\n${block}\n${GENERATED_END}`;
  const start = text.indexOf(GENERATED_START);
  const end = text.indexOf(GENERATED_END);
  if (start >= 0 && end > start) {
    return text.slice(0, start) + wrapped + text.slice(end + GENERATED_END.length);
  }
  return `${text.trimEnd()}\n\n${wrapped}\n`;
}
