/** One-line human summary of a settled tool call, from its rendered
 *  output text. Pure; `null` means "nothing useful to add". */
export function toolSummary(tool: string, output: string | null): string | null {
	if (output == null) return null;
	const lines = output.split("\n").filter((l) => l.trim().length > 0);
	switch (tool) {
		case "read": {
			const body = output.split("\n[")[0] ?? output;
			const n = body.split("\n").length;
			return `${n} ${n === 1 ? "line" : "lines"}`;
		}
		case "ls":
			if (output.trim() === "Directory is empty") return "0 entries";
			return `${lines.length} ${lines.length === 1 ? "entry" : "entries"}`;
		case "find": {
			const files = lines.filter((l) => !l.startsWith("["));
			if (/^Search (timed out|aborted)/.test(output)) return "search incomplete";
			return files.length === 0 || /^No /.test(output)
				? "no files found"
				: `${files.length} ${files.length === 1 ? "file" : "files"} found`;
		}
		case "grep": {
			const hits = lines.filter((l) => /^.+:\d+[:-]/.test(l));
			if (hits.length === 0) return /timed out|aborted/i.test(output) ? "search incomplete" : "no matches";
			const files = new Set(hits.map((l) => l.replace(/:\d+[:-].*$/, "")));
			const partial = /timed out|aborted/i.test(output) ? ", search incomplete" : "";
			return `${hits.length} ${hits.length === 1 ? "match" : "matches"} in ${files.size} ${files.size === 1 ? "file" : "files"}${partial}`;
		}
		default:
			return null;
	}
}
