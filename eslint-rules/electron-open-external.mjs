/**
 * lh/electron-open-external — docs/electron-security.md.
 *
 * `shell.openExternal(...)` (including `electron.shell.openExternal(...)` and
 * a destructured `openExternal` from `shell`) may be called only inside
 * approved functions listed in the rule's `allow` option. Renderer-originated
 * links must go through `openExternalLink`.
 */

function propertyName(node) {
	if (!node.computed && node.property.type === "Identifier") return node.property.name;
	if (node.property.type === "Literal" && typeof node.property.value === "string") return node.property.value;
	return null;
}

function keyName(prop) {
	if (!prop.computed && prop.key.type === "Identifier") return prop.key.name;
	if (prop.key.type === "Literal" && typeof prop.key.value === "string") return prop.key.value;
	return null;
}

function isRequireCall(node, moduleName) {
	return (
		node.type === "CallExpression" &&
		node.callee.type === "Identifier" &&
		node.callee.name === "require" &&
		node.arguments.length === 1 &&
		node.arguments[0].type === "Literal" &&
		node.arguments[0].value === moduleName
	);
}

function isElectronExpr(node) {
	return (node.type === "Identifier" && node.name === "electron") || isRequireCall(node, "electron");
}

function isShellExpr(node) {
	if (node.type === "Identifier" && node.name === "shell") return true;
	if (isRequireCall(node, "shell")) return true;
	return node.type === "MemberExpression" && propertyName(node) === "shell" && isElectronExpr(node.object);
}

function patternBindsOpenExternal(pattern, localName) {
	if (pattern.type !== "ObjectPattern") return false;
	for (const prop of pattern.properties) {
		if (prop.type !== "Property" || keyName(prop) !== "openExternal") continue;
		const target = prop.value.type === "AssignmentPattern" ? prop.value.left : prop.value;
		if (target.type === "Identifier" && target.name === localName) return true;
	}
	return false;
}

function patternBindsShellOpenExternal(pattern, localName) {
	if (pattern.type !== "ObjectPattern") return false;
	for (const prop of pattern.properties) {
		if (prop.type !== "Property" || keyName(prop) !== "shell") continue;
		if (patternBindsOpenExternal(prop.value, localName)) return true;
	}
	return false;
}

function isDestructuredFromShell(declarator, localName) {
	const { init, id } = declarator;
	if (!init) return false;
	if (isShellExpr(init) && patternBindsOpenExternal(id, localName)) return true;
	if (isElectronExpr(init) && patternBindsShellOpenExternal(id, localName)) return true;
	return false;
}

function findVariable(scope, name) {
	for (let s = scope; s; s = s.upper) {
		const variable = s.set.get(name);
		if (variable) return variable;
	}
	return null;
}

function isDestructuredOpenExternalCall(callee, sourceCode) {
	if (callee.type !== "Identifier") return false;
	const variable = findVariable(sourceCode.getScope(callee), callee.name);
	if (!variable) return false;
	return variable.defs.some((def) => {
		if (def.type === "ImportBinding") {
			return (
				def.parent?.type === "ImportDeclaration" &&
				def.parent.source.value === "shell" &&
				def.node.type === "ImportSpecifier" &&
				(def.node.imported.type === "Identifier" ? def.node.imported.name : def.node.imported.value) === "openExternal"
			);
		}
		if (def.type === "Variable" && def.node.type === "VariableDeclarator") {
			return isDestructuredFromShell(def.node, def.name.name);
		}
		return false;
	});
}

function isOpenExternalCall(callNode, sourceCode) {
	const { callee } = callNode;
	if (callee.type === "MemberExpression" && propertyName(callee) === "openExternal") {
		return isShellExpr(callee.object);
	}
	return isDestructuredOpenExternalCall(callee, sourceCode);
}

function functionName(fnNode) {
	if (fnNode.id?.name) return fnNode.id.name;
	const { parent } = fnNode;
	if (!parent) return null;
	if (parent.type === "VariableDeclarator" && parent.init === fnNode && parent.id.type === "Identifier") {
		return parent.id.name;
	}
	if (
		(parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") &&
		parent.value === fnNode
	) {
		return keyName(parent);
	}
	return null;
}

function nearestEnclosingNamedFunction(node) {
	for (let cur = node.parent; cur; cur = cur.parent) {
		if (
			cur.type === "FunctionDeclaration" ||
			cur.type === "FunctionExpression" ||
			cur.type === "ArrowFunctionExpression"
		) {
			const name = functionName(cur);
			if (name) return name;
		}
	}
	return null;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "Restrict shell.openExternal calls to approved functions (docs/electron-security.md).",
		},
		schema: [
			{
				type: "object",
				properties: {
					allow: {
						type: "array",
						items: { type: "string" },
						uniqueItems: true,
					},
				},
				additionalProperties: false,
			},
		],
		messages: {
			disallowed:
				"shell.openExternal is allowed only inside approved functions (lh/electron-open-external allow list in eslint.config.mjs). Renderer links must go through openExternalLink; see docs/electron-security.md.",
		},
	},
	create(context) {
		const allow = new Set(context.options[0]?.allow ?? []);
		const { sourceCode } = context;

		return {
			CallExpression(node) {
				if (!isOpenExternalCall(node, sourceCode)) return;
				const enclosing = nearestEnclosingNamedFunction(node);
				if (enclosing && allow.has(enclosing)) return;
				context.report({ node, messageId: "disallowed" });
			},
		};
	},
};
