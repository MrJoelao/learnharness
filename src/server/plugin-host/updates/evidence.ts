import { PLUGIN_API_VERSION } from "../../../core/plugins.ts";
import { compareCommunityVersions, type CommunityRelease } from "../../../core/community-catalog.ts";
import { catalogTreeDigest } from "../../community-plugin-files.ts";
import { catalogUpdateId, type StagedCommunityUpdate } from "../../community-plugin-updates.ts";
import { pluginRoot, type CatalogInstall, type State } from "../state.ts";
import type { Package } from "../types.ts";
import type { UpdateEnv } from "./env.ts";

export type StagedBinding = Pick<StagedCommunityUpdate, "repository" | "installedRevision" | "installedTree">;

export function attestedUpdate({ ctx }: UpdateEnv, pkg: Package, state: State): CatalogInstall | undefined {
	const { id, origin, manifest, revision } = pkg.info;
	const install = state.catalog[id];
	if (origin !== "community" || !manifest || pkg.blocked || !catalogUpdateId(id)) return;
	if (!install || install.revision !== revision) return;
	try { pluginRoot(ctx.directory); pluginRoot(pkg.rootDirectory); } catch { return; }
	return catalogTreeDigest(pkg.directory) === install.tree ? install : undefined;
}

export const bindsInstalled = (binding: StagedBinding, install: CatalogInstall) =>
	binding.repository === install.repository && binding.installedRevision === install.revision && binding.installedTree === install.tree;

export const matchesInstalled = (pending: StagedCommunityUpdate, installed: CatalogInstall, version: string) =>
	bindsInstalled(pending, installed) && compareCommunityVersions(pending.version, version) > 0;

export const stageBinding = (id: string, install: CatalogInstall, release: CommunityRelease): StagedCommunityUpdate =>
	({ id, repository: install.repository, installedRevision: install.revision, installedTree: install.tree, version: release.version, sha256: release.sha256 });

export const compatibleUpdate = ({ ctx }: UpdateEnv, release: CommunityRelease) =>
	release.apiVersion === PLUGIN_API_VERSION && compareCommunityVersions(ctx.deps.appVersion, release.minAppVersion) >= 0;
