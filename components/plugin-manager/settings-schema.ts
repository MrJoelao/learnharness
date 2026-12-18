type Row = Record<string, unknown>;
const invalidSettings = (detail: string): never => { throw new Error(`Plugin settings mount must be a function or a valid row schema: ${detail}`); };

const isFreshKey = (key: unknown, keys: Set<string>) => typeof key === "string" && !!key.trim() && !keys.has(key);

function checkSettingsRow(row: Row, keys: Set<string>) {
	if (!row || typeof row !== "object" || !isFreshKey(row.key, keys)) invalidSettings("row keys must be nonempty and unique");
	keys.add(row.key as string);
	if (typeof row.label !== "string" || !row.label.trim() || typeof row.onChange !== "function") invalidSettings("rows need a label and onChange callback");
	if (row.validate !== undefined && typeof row.validate !== "function") invalidSettings("validate must be a function");
	if (row.disabled !== undefined && typeof row.disabled !== "boolean") invalidSettings("disabled must be boolean");
}

function checkNumericRow(row: Row) {
	if (typeof row.value !== "number" || !Number.isFinite(row.value)) invalidSettings("numeric value must be finite");
	for (const key of ["min", "max", "step"] as const) if (row[key] !== undefined && (typeof row[key] !== "number" || !Number.isFinite(row[key]))) invalidSettings(`${key} must be finite`);
	if (typeof row.min === "number" && typeof row.max === "number" && row.min > row.max) invalidSettings("minimum exceeds maximum");
	if (typeof row.step === "number" && row.step <= 0) invalidSettings("step must be positive");
}

function checkDropdownRow(row: Row) {
	if (typeof row.value !== "string" || !Array.isArray(row.options) || row.options.some(option => !option || typeof option.value !== "string" || typeof option.label !== "string")) invalidSettings("dropdown needs a string value and options");
}

const ROW_CONTROLS: Readonly<Record<string, (row: Row) => void>> = {
	toggle: row => { if (typeof row.value !== "boolean") invalidSettings("toggle value must be boolean"); },
	text: row => { if (typeof row.value !== "string") invalidSettings("text value must be a string"); },
	dropdown: checkDropdownRow,
	number: checkNumericRow,
	slider: checkNumericRow,
};

export function validateSettingsSchema(value: unknown): asserts value is import("@/src/core").PluginSettingsSchema {
	if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray((value as { rows?: unknown }).rows)) invalidSettings("rows must be an array");
	const keys = new Set<string>();
	for (const row of (value as { rows: Row[] }).rows) {
		checkSettingsRow(row, keys);
		const control = typeof row.type === "string" && Object.hasOwn(ROW_CONTROLS, row.type) ? ROW_CONTROLS[row.type] : undefined;
		if (!control) invalidSettings("unknown row control type");
		else control(row);
	}
}

