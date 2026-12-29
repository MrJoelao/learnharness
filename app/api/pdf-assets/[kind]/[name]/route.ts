import { readFile } from "node:fs/promises";
import { join } from "node:path";

function assetType(kind: string, name: string) {
	switch (kind) {
		case "cmaps":
			return /^[a-z0-9-]+\.bcmap$/i.test(name) ? "application/octet-stream" : undefined;
		case "standard_fonts":
			return /^[a-z0-9-]+\.(ttf|pfb)$/i.test(name) ? "application/octet-stream" : undefined;
		case "wasm":
			if (/^[a-z0-9_]+\.wasm$/.test(name)) return "application/wasm";
			if (/^[a-z0-9_]+_nowasm_fallback\.js$/.test(name)) return "text/javascript";
			return undefined;
	}
}

export async function GET(_request: Request, { params }: { params: Promise<{ kind: string; name: string }> }) {
	const { kind, name } = await params;
	const type = assetType(kind, name);
	if (!type) return new Response(null, { status: 404 });
	try {
		const path = join(process.cwd(), "node_modules", "pdfjs-dist", kind, name);
		const bytes = await readFile(/* turbopackIgnore: true */ path);
		return new Response(new Uint8Array(bytes), {
			headers: { "Content-Type": type, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" },
		});
	} catch {
		return new Response(null, { status: 404 });
	}
}
