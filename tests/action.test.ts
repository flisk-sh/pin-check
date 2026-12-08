import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../action/scan";

const sha = (c: string) => c.repeat(40);

describe("action", () => {
	const root = mkdtempSync(join(tmpdir(), "pin-"));
	mkdirSync(join(root, ".github/workflows"), { recursive: true });
	writeFileSync(
		join(root, ".github/workflows/any-name.yaml"),
		`- uses: a/b@v1\n- uses: c/gone@v1\n- uses: a/b@${sha("c")}\n- uses: ./x\n- uses: docker://alpine:3\n`,
	);
	const { files, sarif, unpinned } = scan(root, (_owner, repo) =>
		repo === "b" ? `${sha("a")}\trefs/tags/v1\n${sha("b")}\trefs/tags/v1^{}\n` : undefined,
	);
	const messages = sarif.runs[0].results.map((r) => r.message.text);

	it("reads workflows of any name", () => expect(files).toEqual([".github/workflows/any-name.yaml"]));

	it("gives the commit behind an annotated tag, and never invents one", () => {
		expect(messages[0]).toContain(`uses: a/b@${sha("b")} # v1`);
		expect(messages[1]).toContain("Current commit unknown");
		expect(unpinned).toHaveLength(3);
	});
});
