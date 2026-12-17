import type { PluginAgentDefinition } from "../../core/plugin-agents.ts";
import { clone, identifier } from "./shared.ts";

/** Validate a plugin-supplied definition and return the service's own copy. */
export function copyDefinition(input: PluginAgentDefinition): PluginAgentDefinition {
	if (typeof input.instructions !== "string" || !input.model) throw new Error("Invalid plugin agent definition");
	if (input.maxTurns !== undefined && (!Number.isSafeInteger(input.maxTurns) || input.maxTurns < 1)) throw new Error("Invalid maxTurns");
	const names = new Set<string>();
	for (const tool of input.tools ?? []) {
		identifier(tool.name, "tool name");
		if (names.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
		names.add(tool.name);
		if (tool.kind !== undefined && tool.kind !== "server" && tool.kind !== "input") throw new Error("Invalid tool kind");
		const toolName = tool.name;
		if (tool.kind === "input") {
			if (tool.execute !== undefined) throw new Error(`Input tools are declarative; execute is not allowed: ${toolName}`);
			if (tool.endRun !== undefined) throw new Error(`Input tools always pause; endRun is not allowed: ${toolName}`);
		} else if (typeof tool.execute !== "function") throw new Error(`Missing execute for server tool: ${toolName}`);
	}
	return { ...input, model: clone(input.model), tools: input.tools?.map((t) => ({ ...t, parameters: clone(t.parameters), resultSchema: t.resultSchema ? clone(t.resultSchema) : undefined })) };
}
