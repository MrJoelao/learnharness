/** One-line human summary of a settled tool call, from its input and rendered
 *  output text. Pure; `null` means "nothing useful to add". */
export function toolSummary(tool: string, input: unknown, output: string | null): string | null {
	if (output == null) return null;
	const inp = (input ?? {}) as Record<string, unknown>;
	const path = typeof inp.path === "string" && inp.path.length > 0 ? inp.path : null;
	const lines = output.split("\n").filter((l) => l.trim().length > 0);
	switch (tool) {
		case "read": {
			const body = output.split("\n[")[0] ?? output;
			const n = body.split("\n").length;
			return `${path ? `read ${path}` : "read"} (${n} ${n === 1 ? "line" : "lines"})`;
		}
		case "ls":
			return `${path ?? "~"} (${lines.length} ${lines.length === 1 ? "entry" : "entries"})`;
		case "find": {
			const files = lines.filter((l) => !l.startsWith("["));
			return files.length === 0 || /^No |^Search timed out/.test(output)
				? "no files found"
				: `${files.length} ${files.length === 1 ? "file" : "files"} found`;
		}
		case "grep": {
			const hits = lines.filter((l) => /^.+:\d+[:-]/.test(l));
			if (hits.length === 0) return "no matches";
			const files = new Set(hits.map((l) => l.replace(/:\d+[:-].*$/, "")));
			return `${hits.length} ${hits.length === 1 ? "match" : "matches"} in ${files.size} ${files.size === 1 ? "file" : "files"}`;
		}
		default:
			return null;
	}
}
