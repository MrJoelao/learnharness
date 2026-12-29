const fs = require("node:fs");
const path = require("node:path");

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const rasterTypes = {
	".png": ["image/png", (bytes) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))],
	".jpg": ["image/jpeg", (bytes) => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255],
	".jpeg": ["image/jpeg", (bytes) => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255],
	".gif": ["image/gif", (bytes) => /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))],
	".webp": ["image/webp", (bytes) => bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"],
};

async function readDocumentImage(documentPath, source) {
	if (typeof documentPath !== "string" || documentPath.length > 4096 || !path.isAbsolute(documentPath)
		|| !/\.m(?:d|arkdown)$/i.test(documentPath) || typeof source !== "string" || source.length > 4096) return null;
	try {
		const relative = decodeURIComponent(source);
		if (/[\\:\0]/.test(relative) || path.isAbsolute(relative) || relative.split("/").includes("..")) return null;
		const type = rasterTypes[path.extname(relative).toLowerCase()];
		if (!type) return null;
		const directory = await fs.promises.realpath(path.dirname(documentPath));
		const image = await fs.promises.realpath(path.resolve(directory, relative));
		const inside = path.relative(directory, image);
		if (!inside || path.isAbsolute(inside) || inside === ".." || inside.startsWith(`..${path.sep}`)) return null;
		const expected = await fs.promises.stat(image, { bigint: true });
		if (!expected.isFile()) return null;

		const handle = await fs.promises.open(image, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
		try {
			const stats = await handle.stat({ bigint: true });
			if (!stats.isFile() || stats.dev !== expected.dev || stats.ino !== expected.ino
				|| stats.size > MAX_IMAGE_BYTES || await fs.promises.realpath(image) !== image) return null;
			const current = await fs.promises.stat(image, { bigint: true });
			if (stats.dev !== current.dev || stats.ino !== current.ino) return null;
			const buffer = Buffer.alloc(Number(stats.size));
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
			const bytes = buffer.subarray(0, bytesRead);
			const [mime, verify] = type;
			return verify(bytes) ? { mime, bytes: Uint8Array.from(bytes) } : null;
		} finally {
			await handle.close();
		}
	} catch {
		return null;
	}
}

module.exports = { readDocumentImage };
