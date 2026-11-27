// Markdown-style bold shorthand: "**texto**" → "[b]texto[/b]".
//
// Applied at every inline-rendering entry point (PDF, HTML export, visual
// editor) so authors can type **negrito** instead of the [b]…[/b] tags.
// The pair must be on the same line and enclose non-blank text; an unmatched
// "**" is left as literal asterisks.
const BOLD_MD_RE = /\*\*(?=\S)([^\n]*?\S)\*\*/g;

export function mdBoldToTags(text: string): string {
  if (!text || !text.includes("**")) return text;
  return text.replace(BOLD_MD_RE, "[b]$1[/b]");
}
