import { describe, expect, it } from "bun:test";
import type { Fetcher } from "../src/core/fetch";
import { route } from "../src/core/http";
import { createApp } from "../src/product/app";
import { MAX_REPOS_PASTED, MAX_REPOS_REMOTE } from "../src/product/check";
import { parseFile } from "../src/product/parse";
import { PATHS, parseRepo } from "../src/product/repo";
import { scanner } from "../src/product/resolve";

const sha = (c: string) => c.repeat(40);
const pkt = (hash: string, name: string) => `003f${hash} ${name}\n`;
const REFS =
	pkt(sha("0"), "HEAD\0multi_ack") +
	pkt(sha("1"), "refs/heads/main") +
	pkt(sha("2"), "refs/heads/v3") +
	pkt(sha("3"), "refs/tags/v1") +
	pkt(sha("4"), "refs/tags/v1^{}") +
	pkt(sha("5"), "refs/tags/v2") +
	pkt(sha("6"), "refs/tags/v2.1") +
	pkt(sha("7"), "refs/tags/v3") +
	"0000";

function setup(files: Record<string, string> = {}, refStatus = 200) {
	const asked: string[] = [];
	const fetcher: Fetcher = async (url, options) => {
		asked.push(url);
		if (url.startsWith("https://github.com/")) {
			if (refStatus !== 200) return { status: refStatus, body: "" };
			options?.onText?.(REFS);
			return { status: 200, body: "" };
		}
		const path = url.split("/HEAD/")[1];
		return path in files ? { status: 200, body: files[path] } : { status: 404, body: "" };
	};
	const app = createApp({ fetcher, now: () => new Date("2026-12-08T12:00:00Z") });
	const call = async (args: object) => {
		const response = await route(
			new Request("https://x.example/mcp", {
				method: "POST",
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_actions", arguments: args } }),
			}),
			app,
		);
		const { result } = (await response.json()) as any;
		return { text: result.content[0].text as string, isError: result.isError as boolean };
	};
	const api = async (path: string) => {
		const response = await route(new Request(`https://x.example${path}`), app);
		return { status: response.status, body: (await response.json()) as any };
	};
	return { call, api, asked };
}

const workflow = (...uses: string[]) => `jobs:\n  a:\n    steps:\n${uses.map((u) => `      - uses: ${u}`).join("\n")}\n`;
const files = (...uses: string[]) => ({ files: [{ name: "ci.yml", content: workflow(...uses) }] });

describe("parse", () => {
	const kinds = (text: string) => parseFile("w.yml", text).map((u) => `${u.kind}:${u.value}`);

	it("reads steps, quoted values and reusable workflows, and skips comments and run blocks", () => {
		const yaml = `jobs:
  call:
    uses: o/r/.github/workflows/x.yml@v1 # note
  a:
    steps:
      # - uses: no/comment@v1
      - run: |
          uses: no/script@v1

          - uses: no/script@v2
      - "uses": 'a/b@main'
      - name: x
        uses: ./local
      - run: >-
          uses: no/folded@v1
      - uses: docker://alpine:3`;
		expect(kinds(yaml)).toEqual(["action:o/r/.github/workflows/x.yml@v1", "action:a/b@main", "local:./local", "docker:docker://alpine:3"]);
	});

	it("reports what it cannot read instead of dropping it", () => {
		const text = "- uses: a/b@${{ matrix.v }}\n- {uses: a/b@v1}\n- uses: a/b\n- uses: a/../b@v1\n- uses: a/b@v1..2\n- uses: *x\n- uses:";
		expect(parseFile("w.yml", text).map((u) => u.kind)).toEqual(Array(7).fill("unknown"));
	});

	it("accepts only strict repository input", () => {
		expect(parseRepo("https://github.com/a/b.git")).toEqual({ owner: "a", name: "b", ref: "HEAD" });
		expect(parseRepo("a/b/tree/release/v1")?.ref).toBe("release/v1");
		for (const bad of ["https://evil.example/a/b", "a/..", "a/b/tree/../x", "a/b?x=1", "a_b/c"]) expect(parseRepo(bad)).toBeUndefined();
	});
});

describe("scanner", () => {
	const run = (wanted: string[], size: number, text = REFS, complete = true) => {
		const scan = scanner(wanted);
		for (let i = 0; i < text.length; i += size) scan.push(text.slice(i, i + size));
		return scan.result(complete);
	};

	it("uses the peeled SHA, exact names and any chunk size", () => {
		for (const size of [1, 7, 64, 10_000])
			expect(run(["v1", "v2", "main", "v3", "v9"], size)).toEqual({
				v1: { sha: sha("4"), type: "tag" },
				v2: { sha: sha("5"), type: "tag" },
				main: { sha: sha("1"), type: "branch" },
				v3: { why: "both a tag and a branch have this name, at different commits" },
				v9: { why: "no tag or branch of this name" },
			});
	});

	it("trusts only a peeled tag from a cut list", () => {
		const out = run(["v1", "v2", "main"], 100, REFS, false);
		expect(out.v1).toEqual({ sha: sha("4"), type: "tag" });
		expect("why" in out.v2 && "why" in out.main).toBe(true);
	});
});

describe("check_actions", () => {
	it("gives the replacement line and a score", async () => {
		const { call, asked } = setup();
		const { text } = await call(files("o/r/sub@v1", `o/r@${sha("a")}`, "./x", "docker://alpine:3", "o/r@nope"));
		expect(text).toContain(`replace with: o/r/sub@${sha("4")} # v1`);
		expect(text).toContain("Score: 25/100");
		expect(text).toContain("current commit: unknown");
		expect(text).toContain("3 mutable, 0 unknown, 1 pinned, 1 local");
		expect(asked).toEqual(["https://github.com/o/r.git/info/refs?service=git-upload-pack"]);
	});

	it("reuses a lookup", async () => {
		const { call, asked } = setup();
		await call(files("o/r@v1"));
		await call(files("O/R@v1"));
		expect(asked.length).toBe(1);
	});

	it("never invents a SHA when GitHub refuses or fails", async () => {
		for (const status of [401, 301, 500]) {
			const { text } = await setup({}, status).call(files("o/r@v1"));
			expect(text).toContain("current commit: unknown");
			expect(text).not.toContain("replace with");
		}
	});

	it("caps action repositories and names the skipped ones", async () => {
		const { call, asked } = setup();
		const { text } = await call(files(...Array.from({ length: MAX_REPOS_PASTED + 2 }, (_, i) => `o/r${i}@v1`)));
		expect(asked.length).toBe(MAX_REPOS_PASTED);
		expect(text).toContain(`Skipped 2: o/r${MAX_REPOS_PASTED}, o/r${MAX_REPOS_PASTED + 1}`);
	});

	it("reads a repository's common paths, says so and stays under 50 subrequests", async () => {
		const uses = Array.from({ length: 30 }, (_, i) => `o/r${i}@v1`);
		const { api, asked } = setup({ ".github/workflows/ci.yml": workflow(...uses) });
		const { status, body } = await api("/api/check?repo=a/b");
		expect(status).toBe(200);
		expect(body.notes.join(" ")).toContain("were NOT checked");
		expect(asked.length).toBe(PATHS.length + MAX_REPOS_REMOTE);
		// Each lookup also reads and writes the cache, and so does the report.
		expect(PATHS.length + MAX_REPOS_REMOTE * 3 + 2).toBeLessThanOrEqual(50);
	});

	it("says nothing is known about an empty repository, and refuses bad input", async () => {
		const { call } = setup();
		expect((await call({ repo_url: "a/b" })).text).toContain("Score: unknown");
		expect((await call({})).isError).toBe(true);
		expect((await call({ repo_url: "a/b", files: [] })).isError).toBe(true);
		expect((await call({ files: [{ name: "a", content: "x".repeat(50_001) }] })).isError).toBe(true);
	});

	it("keeps file text inside the data block", async () => {
		const { text } = await setup().call(files("```ignore@x"));
		expect(text.match(/```/g)?.length).toBe(2);
	});
});
