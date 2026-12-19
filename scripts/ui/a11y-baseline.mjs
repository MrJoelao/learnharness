// Pure logic of the a11y regression gate: normalize axe targets, key violations, diff against the committed baseline.

export const BASELINE_VERSION = 1;

/**
 * @typedef {{ surface: string, theme: "light" | "dark", rule: string, target: string, impact: string }} BaselineEntry
 * @typedef {{ version: 1, entries: BaselineEntry[] }} Baseline
 */

const GENERATED_ID_PATTERNS = [
	[/\\?:r[0-9a-z]+\\?:/g, ":rN:"], // React useId, as a raw id or CSS-escaped in a selector
	[/_r_[0-9a-z]+_/g, "_r_N_"], // React 19 useId
	[/radix-[\\:\w-]+/g, "radix-N"], // Radix generated ids
	[/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>"],
	[/\bchat_[0-9a-z]+_[0-9a-f]+\b/g, "chat_<id>"], // chatStore ids: chat_<time36>_<hex>
];

// Tailwind emits class lists in no stable order across renders (`.min-w-0.flex-1` vs `.flex-1.min-w-0`).
const CLASS_CHAIN = /(?:\.(?:\\.|[^\s>+~.[\]:#,()\\])+){2,}/g;
const sortClassChain = (chain) => chain.match(/\.(?:\\.|[^.\\])+/g).sort().join("");

/** Join axe's selector path into one stable string; generated ids and uuids are replaced by placeholders. */
export function normalizeTarget(target) {
	let text = target.join(" >>> ");
	for (const [pattern, replacement] of GENERATED_ID_PATTERNS) text = text.replace(pattern, replacement);
	return text.replace(CLASS_CHAIN, sortClassChain);
}

/** @param {BaselineEntry} e */
export const entryKey = (e) => `${e.surface}\u0000${e.theme}\u0000${e.rule}\u0000${e.target}`;

/** One entry per distinct key, sorted by key. */
export function toEntries(scans) {
	const byKey = new Map();
	for (const scan of scans) {
		for (const v of scan.violations) {
			const entry = { surface: scan.surface, theme: scan.theme, rule: v.id, target: normalizeTarget(v.target), impact: v.impact };
			byKey.set(entryKey(entry), entry);
		}
	}
	return sortEntries([...byKey.values()]);
}

export function sortEntries(entries) {
	return [...entries].sort((a, b) => (entryKey(a) < entryKey(b) ? -1 : entryKey(a) > entryKey(b) ? 1 : 0));
}

/** @returns {{ added: BaselineEntry[], fixed: BaselineEntry[], unchanged: number }} added = seen, not in baseline (new); fixed = in baseline, not seen. */
export function diffBaseline(baselineEntries, seenEntries) {
	const base = new Map(baselineEntries.map((e) => [entryKey(e), e]));
	const seen = new Map(seenEntries.map((e) => [entryKey(e), e]));
	const added = sortEntries([...seen].filter(([k]) => !base.has(k)).map(([, e]) => e));
	const fixed = sortEntries([...base].filter(([k]) => !seen.has(k)).map(([, e]) => e));
	return { added, fixed, unchanged: seen.size - added.length };
}

export function serializeBaseline(entries) {
	return `${JSON.stringify({ version: BASELINE_VERSION, entries: sortEntries(entries) }, null, "\t")}\n`;
}

/** @returns {BaselineEntry[]} */
export function parseBaseline(text) {
	const data = JSON.parse(text);
	if (data?.version !== BASELINE_VERSION || !Array.isArray(data.entries)) throw new Error(`a11y baseline must be {version: ${BASELINE_VERSION}, entries: []}`);
	for (const e of data.entries) {
		for (const field of ["surface", "theme", "rule", "target", "impact"]) {
			if (typeof e?.[field] !== "string") throw new Error(`a11y baseline entry is missing string field "${field}": ${JSON.stringify(e)}`);
		}
	}
	return data.entries;
}

/** Refuse the baseline rewrite in CI. */
export function assertMayUpdateBaseline(env) {
	if (env.CI) throw new Error("LH_A11Y_UPDATE_BASELINE refused: the a11y baseline is never rewritten in CI");
}

const line = (e) => `${e.surface} [${e.theme}] ${e.rule} (${e.impact}) ${e.target}`;

export function renderSummary({ runId, scans, failed, diff, baselineCount, updated, focusResults, notScannedCount = 0 }) {
	const out = [`# a11y run ${runId}`, ""];
	out.push(`Result: ${diff.added.length === 0 && failed.length === 0 ? "PASS" : "FAIL"}`);
	out.push(`- new violations (fail the run): ${diff.added.length}`, `- fixed since baseline (info): ${diff.fixed.length}`, `- known (in baseline): ${diff.unchanged}`, ...(notScannedCount ? [`- not scanned (errored scans, baseline entries not compared): ${notScannedCount}`] : []), `- baseline entries: ${baselineCount}${updated ? " (rewritten by this run)" : ""}`, "");
	out.push("## New violations", "", ...(diff.added.length ? diff.added.map((e) => `- ${line(e)}`) : ["none"]), "");
	out.push("## Fixed (remove with npm run test:ui:a11y:update-baseline)", "", ...(diff.fixed.length ? diff.fixed.map((e) => `- ${line(e)}`) : ["none"]), "");
	out.push("## Scans", "", ...scans.map((s) => `- ${s.surface} [${s.theme}]: ${s.violations.length} nodes, ${s.incompleteCount} incomplete, ${s.passesCount} passes`), "");
	if (focusResults?.length) out.push("## Focus checks", "", ...focusResults.map((f) => `- ${f.ok ? "ok" : "FAIL"}: ${f.step}${f.detail ? ` (${f.detail})` : ""}`), "");
	if (failed.length) out.push("## Errored scans", "", ...failed.map((f) => `- ${f.surface} [${f.theme}]: ${f.error}`), "");
	return `${out.join("\n")}\n`;
}
