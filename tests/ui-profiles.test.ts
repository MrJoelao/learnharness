import { strict as assert } from "node:assert";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { seedProfile } from "../scripts/ui/profiles.mjs";

test("demo profiles produce the same records and empty writes nothing", async () => {
	const dirs = Array.from({ length: 3 }, () => mkdtempSync(join(tmpdir(), "lh-ui-profile-")));
	try {
		await seedProfile("empty", dirs[0]!);
		assert.deepEqual(readdirSync(dirs[0]!), []);
		const read = (dir: string) => {
			const script = `import {chatStore} from './src/store/chats.ts'; import {graphStore} from './src/store/graph.ts'; import {workspaceStore} from './src/store/workspaces.ts'; import {topicOrganizationStore} from './src/store/topic-organization.ts'; import {studyStore} from './src/store/study.ts'; const chat = chatStore.listChats()[0]; const value = { chat: chatStore.getChat(chat.id), nodes: graphStore.readNodes(), chains: graphStore.readChains(), workspaces: workspaceStore.list(), topics: topicOrganizationStore.read(), study: studyStore.readIntervals() }; process.stdout.write(JSON.stringify(value).replaceAll(chat.id, 'CHAT_ID'));`;
			const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: { ...process.env, LH_DATA_DIR: dir }, encoding: "utf8" });
			assert.equal(result.status, 0, result.stderr);
			return JSON.parse(result.stdout);
		};
		await seedProfile("demo", dirs[1]!);
		await seedProfile("demo", dirs[2]!);
		const first = read(dirs[1]!);
		assert.equal(first.chat.title, "Learning about plants");
		assert.equal(first.chat.messages.length, 2);
		assert.equal(first.nodes.length, 2);
		assert.equal(first.workspaces.workspaces[0].title, "Plant study");
		assert.deepEqual(first, read(dirs[2]!));
	} finally { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); }
});
