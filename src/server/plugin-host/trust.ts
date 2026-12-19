import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import type { ApprovalCarry } from "./updates.ts";
import { snapshot } from "./state.ts";
import { PluginHostError, type PluginHostDependencies } from "./types.ts";

const TrustedPluginsSchema = z.object({
	version: z.literal(1),
	approved: z.record(z.string(), z.object({
		revision: z.string().min(1),
		approvedAt: z.string(),
	})),
});


export function trustedPluginsPathFor(pluginDirectory: string): string {
	return path.resolve(/* turbopackIgnore: true */ pluginDirectory, "..", "sync", "trusted-plugins.json");
}

export function readTrustedCommunityRevisions(trustFile: string): Record<string, string> {
	try {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ trustFile);
		if (stat.isSymbolicLink() || !stat.isFile()) return {};
		const raw = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ trustFile, "utf8"));
		const parsed = TrustedPluginsSchema.safeParse(raw);
		if (!parsed.success) return {};
		const out: Record<string, string> = Object.create(null);
		for (const [id, entry] of Object.entries(parsed.data.approved)) {
			out[id] = entry.revision;
		}
		return out;
	} catch {
		return {};
	}
}

export function recordTrustedCommunityPlugin(trustFile: string, id: string, revision: string): void {
	const syncDir = path.dirname(trustFile);
	try {
		const dirStat = fs.lstatSync(/* turbopackIgnore: true */ syncDir);
		if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
			throw new PluginHostError(500, "Unsafe sync trust directory");
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Unsafe sync trust directory");
		}
	}
	let data: z.infer<typeof TrustedPluginsSchema> = { version: 1, approved: {} };
	let fileExists = false;
	try {
		const stat = fs.lstatSync(/* turbopackIgnore: true */ trustFile);
		if (stat.isSymbolicLink() || !stat.isFile()) {
			throw new PluginHostError(500, "Unsafe trusted-plugins.json");
		}
		fileExists = true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Unsafe trusted-plugins.json");
		}
	}
	if (fileExists) {
		try {
			const parsed = TrustedPluginsSchema.safeParse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ trustFile, "utf8")));
			if (!parsed.success) throw new PluginHostError(500, "Corrupt trusted-plugins.json");
			data = parsed.data;
		} catch (error) {
			if (error instanceof PluginHostError) throw error;
			throw new PluginHostError(500, "Corrupt trusted-plugins.json");
		}
	}
	data.approved[id] = { revision, approvedAt: new Date().toISOString() };
	fs.mkdirSync(syncDir, { recursive: true });
	writeFileAtomicSync(trustFile, `${JSON.stringify(data, null, 2)}\n`);
}

export function computeCommunityPluginRevision(rootDirectory: string, id: string, appVersion: string): string {
	return snapshot(rootDirectory, id, appVersion, "community").info.revision;
}

/** Approval recording for one host: the injected approver wins over the trust file. */
export function createTrustOps(deps: PluginHostDependencies, trustFile: string) {
	const approveCommunityPlugin = async (id: string, revision: string): Promise<void> => {
		if (deps.onApproveCommunityPlugin) {
			await deps.onApproveCommunityPlugin(id, revision);
			return;
		}
		recordTrustedCommunityPlugin(trustFile, id, revision);
	};
	const carryApprovals = async (carries: readonly ApprovalCarry[]): Promise<void> => {
		if (!carries.length) return;
		const trusted = readTrustedCommunityRevisions(trustFile);
		for (const { id, from, to } of carries) if (trusted[id] === from) await approveCommunityPlugin(id, to);
	};
	const trustedRevisions = () => readTrustedCommunityRevisions(trustFile);
	return { approveCommunityPlugin, carryApprovals, trustedRevisions };
}
