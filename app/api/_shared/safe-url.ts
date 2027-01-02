function isPrivateOrLoopbackHost(rawHost: string): boolean {
	const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "");
	if (
		host === "localhost"
		|| host === "::1"
		|| host === "::"
		|| host === "0.0.0.0"
		|| host.endsWith(".local")
		|| host.endsWith(".localhost")
	) {
		return true;
	}
	if (
		host.includes(":")
		&& (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("::ffff:"))
	) {
		return true;
	}
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (ipv4) {
		const a = Number(ipv4[1]);
		const b = Number(ipv4[2]);
		if (a === 127 || a === 10 || a === 0) return true;
		if (a === 169 && b === 254) return true;
		if (a === 192 && b === 168) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
	}
	return false;
}

export function isSafeHttpsUrl(value: unknown): value is string {
	if (typeof value !== "string") return false;
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== "https:") return false;
		if (isPrivateOrLoopbackHost(parsed.hostname)) return false;
		return true;
	} catch {
		return false;
	}
}
