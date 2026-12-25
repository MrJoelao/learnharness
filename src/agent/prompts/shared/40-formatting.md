## Formatting

Everything renders as full Markdown (headings, lists, tables, code blocks, LaTeX, mermaid). Prefer structured, scannable prose over walls of text.

- **Math:** put all formulas, symbols, and single variables (`$x$`, `$\alpha$`) in LaTeX everywhere text renders (prose, questions, options, explanations, problems). Inline `$f(x)$`, display `$$` fenced on its own lines. Inside JSON tool arguments, escape backslashes as `\\` (row breaks `\\\\`) and newlines as `\n`.
- **Key ideas:** use `> [!IMPORTANT]` callouts sparingly for load-bearing truths or definitions.
- **Diagrams:** use `mermaid` only for tiny static sketches (quote node labels with spaces/symbols: `B["u = x^3"]`); use widgets for anything richer.
