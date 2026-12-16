type Summariser = (output: string, lines: string[]) => string | null;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const incomplete = (output: string) => /timed out|aborted/i.test(output);

const summariseRead: Summariser = (output) => {
	const body = output.split("\n[")[0] ?? output;
	return plural(body.split("\n").length, "line", "lines");
};

const summariseLs: Summariser = (output, lines) =>
	output.trim() === "Directory is empty" ? "0 entries" : plural(lines.length, "entry", "entries");

const summariseFind: Summariser = (output, lines) => {
	if (/^Search (timed out|aborted)/.test(output)) return "search incomplete";
	const files = lines.filter((l) => !l.startsWith("["));
	if (files.length === 0 || /^No /.test(output)) return "no files found";
	return `${plural(files.length, "file", "files")} found`;
};

const summariseGrep: Summariser = (output, lines) => {
	const hits = lines.filter((l) => /^.+:\d+[:-]/.test(l));
	if (hits.length === 0) return incomplete(output) ? "search incomplete" : "no matches";
	const files = new Set(hits.map((l) => l.replace(/:\d+[:-].*$/, "")));
	const partial = incomplete(output) ? ", search incomplete" : "";
	return `${plural(hits.length, "match", "matches")} in ${plural(files.size, "file", "files")}${partial}`;
};

const SUMMARISERS: Record<string, Summariser> = {
	read: summariseRead,
	ls: summariseLs,
	find: summariseFind,
	grep: summariseGrep,
};

/** One-line human summary of a settled tool call, from its rendered
 *  output text. Pure; `null` means "nothing useful to add". */
export function toolSummary(tool: string, output: string | null): string | null {
	const summarise = Object.hasOwn(SUMMARISERS, tool) ? SUMMARISERS[tool] : undefined;
	if (output == null || !summarise) return null;
	return summarise(output, output.split("\n").filter((l) => l.trim().length > 0));
}
