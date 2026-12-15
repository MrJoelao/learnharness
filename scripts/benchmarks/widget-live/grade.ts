/** Blind correctness grading. grade.ts <shotsDir> <files…>. The grader sees the
 *  spec, the document and the screenshots from judge.ts, not which builder made it. */
import { execFile } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { SPECS } from "./specs.ts";

const PARALLEL = 8;
const CLAUDE = ["--model", "sonnet", "--effort", "medium", "--tools", "Read", "--allowedTools", "Read", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"];
const run = promisify(execFile);

const instructions = (spec: unknown) => `Grade a teaching widget generated from this spec:
${JSON.stringify(spec)}
Read widget.html (its source; a shared host runtime may come first) and the screenshots 0.png (initial), ranges.png (all sliders at max) and end.png (after clicking every button once). Trace the code for the default state, the slider extremes and every case the spec names. Judge what a learner would see.
major = teaches something false or a required control/interaction/element is missing or broken. minor = cosmetic, or a small omission.
Reply with only JSON: {"major":["..."],"minor":["..."],"looks":1-5}. looks = visual quality and legibility.`;

async function grade(shots: string, file: string): Promise<object> {
	const name = basename(file, ".html");
	const folder = mkdtempSync(join(tmpdir(), "grade-"));
	try {
		const spec = SPECS[name.split("-")[1] ?? ""];
		if (!spec) throw new Error("the file name does not name a spec");
		copyFileSync(file, join(folder, "widget.html"));
		for (const stage of ["0", "ranges", "end"]) copyFileSync(join(shots, `${name}.${stage}.png`), join(folder, `${stage}.png`));
		const reply = run("claude", ["-p", instructions(spec), ...CLAUDE], { cwd: folder, timeout: 600_000 });
		reply.child.stdin?.end();
		const { stdout } = await reply;
		const json = /\{[\s\S]*\}/.exec(stdout)?.[0];
		if (!json) throw new Error(`no grade in the reply: ${stdout}`);
		return { name, ...JSON.parse(json) as object };
	} catch (error) {
		return { name, error: String(error).slice(-300) };
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

const [shots, ...files] = process.argv.slice(2) as [string, ...string[]];
const queue = files.values();
await Promise.all(Array.from({ length: PARALLEL }, async () => {
	for (const file of queue) console.log(JSON.stringify(await grade(shots, file)));
}));
