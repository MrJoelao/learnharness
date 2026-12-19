import { readState, writeState } from "../state.ts";
import { PluginHostError } from "../types.ts";
import { cancelOptIn } from "./automatic.ts";
import type { UpdateEnv } from "./env.ts";
import { attestedUpdate } from "./evidence.ts";
import { catalogRecoveryIssue, updateGeneration } from "./settings.ts";

export function setAutomaticUpdates(env: UpdateEnv, id: string, enabled: boolean): Promise<void> {
	const { ctx, stateFile } = env;
	return env.enqueue(async () => {
		ctx.assertOpen(); await env.initializeInternal(); updateGeneration(env);
		const state = readState(stateFile), pkg = env.get(id), install = attestedUpdate(env, pkg, state);
		if (!install || catalogRecoveryIssue(env, id)) throw new PluginHostError(409, "Only unchanged catalog builds can use automatic updates.");
		if (enabled && state.automaticUpdates[id] === install.repository) return;
		if (!enabled && !Object.hasOwn(state.automaticUpdates, id)) return;
		if (enabled) state.automaticUpdates[id] = install.repository;
		else delete state.automaticUpdates[id];
		writeState(stateFile, state);
		if (!enabled) cancelOptIn(env, id);
		env.change(); // Never start an extra automatic pass when a preference changes.
	});
}
