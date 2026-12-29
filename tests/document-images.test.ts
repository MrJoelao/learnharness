import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readDocumentImage } from "../electron/document-images.cjs";

test("local Markdown image reads are restricted to actual raster images within the selected file's directory", async () => {
	const scratch = await mkdtemp(join(tmpdir(), "lh-document-image-"));
	try {
		const document = join(scratch, "notes", "Lesson.md");
		const asset = join(dirname(document), "figures", "light graph.png");
		const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==", "base64");
		await mkdir(dirname(asset), { recursive: true });
		await writeFile(asset, png);
		await writeFile(document, "![Light graph](figures/light%20graph.png)");
		await writeFile(join(scratch, "outside.png"), png);
		await writeFile(join(dirname(document), "text.png"), "This is not a PNG");
		const image = await readDocumentImage(document, "figures/light%20graph.png");
		assert.equal(image?.mime, "image/png");
		assert.deepEqual(image?.bytes, Uint8Array.from(png));
		assert.equal(await readDocumentImage(document, "../outside.png"), null);
		assert.equal(await readDocumentImage(document, "%2e%2e/outside.png"), null);
		assert.equal(await readDocumentImage(document, "text.png"), null);
		assert.equal(await readDocumentImage(document, join(scratch, "outside.png")), null);
		if (process.platform !== "win32") {
			await symlink(join(scratch, "outside.png"), join(dirname(document), "link.png"));
			assert.equal(await readDocumentImage(document, "link.png"), null);
		}
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
});
