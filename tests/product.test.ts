import { describe, expect, it } from "bun:test";
import type { Fetcher } from "../src/core/fetch";
import { route } from "../src/core/http";
import { createApp } from "../src/product/app";
import { MAX_REPOS_PASTED, MAX_REPOS_REMOTE } from "../src/product/check";
import { parseFile } from "../src/product/parse";
import { PATHS, parseRepo } from "../src/product/repo";
import { MAX_REF_BYTES, scanner } from "../src/product/resolve";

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

	it("treats a $/ reference as local, as ./ is", () => {
		const yaml = "- uses: $/.github/workflows/plan.yml\n- uses: $/actions/setup";
		expect(kinds(yaml)).toEqual(["local:$/.github/workflows/plan.yml", "local:$/actions/setup"]);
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

describe("review findings", () => {
	it("never takes an Object.prototype member for the SHA of a ref over the cap", async () => {
		const uses = [...Array.from({ length: 10 }, (_, i) => `o/r@v${i}`), "o/r@constructor", "o/r@toString"];
		const { text } = await setup().call(files(...uses));
		expect(text).not.toContain("@undefined");
		expect(text).toContain("skipped: more than");
	});

	it("does not open a block from a comment", () => {
		for (const head of ["jobs: # layout: >", "a: # shell: |", 'a: "x" # y: |'])
			expect(parseFile("w.yml", `${head}\n  s:\n    - uses: evil/x@main\n`).map((u) => u.value)).toEqual(["evil/x@main"]);
		expect(parseFile("w.yml", "- uses: a/b@v4 # pin: |").map((u) => u.kind)).toEqual(["action"]);
		// A # inside a quoted value is not a comment, and a real block after one is still skipped.
		expect(parseFile("w.yml", '- "a # b": |\n    uses: no/x@v1')).toEqual([]);
	});

	it("accepts 100,000 non-ASCII characters", async () => {
		const content = `# ${"漢".repeat(900)}\n`.repeat(50);
		const { isError } = await setup().call({ files: [{ name: "a.yml", content }, { name: "b.yml", content }] });
		expect(isError).toBeFalsy();
	});

	it("reads hostile comment lines in linear time", () => {
		const lines = [" #".repeat(490), `uses:${" ".repeat(900)}a`, `uses: "${'"#'.repeat(450)}`];
		const text = lines.map((l) => `${l}\u2028x\n`.repeat(100)).join("");
		const start = performance.now();
		parseFile("w.yml", text);
		expect(performance.now() - start).toBeLessThan(100);
	});

	it("matches names with regex characters exactly", () => {
		const scan = scanner(["v1.0+a"]);
		scan.push(pkt(sha("a"), "refs/tags/v1x0+a") + pkt(sha("b"), "refs/tags/v1.0+a"));
		expect(scan.result(true)["v1.0+a"]).toEqual({ sha: sha("b"), type: "tag" });
	});

	it("keeps the answer for a ref list that is too long", async () => {
		let lists = 0;
		let downloads = 0;
		const fetcher: Fetcher = async (url, options) => {
			downloads++;
			if (!url.startsWith("https://github.com/"))
				return url.endsWith("/action.yml") ? { status: 200, body: workflow("o/r@v1") } : { status: 404, body: "" };
			lists++;
			options?.onText?.("x".repeat(MAX_REF_BYTES + 1));
			return { status: 200, body: "", error: "stopped at the size limit" };
		};
		const app = createApp({ fetcher });
		const get = () => route(new Request("https://x.example/api/check?repo=a/b"), app);
		await get();
		const after = downloads;
		await get();
		expect(downloads).toBe(after);
		expect(lists).toBe(1);
	});

	it("keeps a report cut by the shared budget, but not that list's answer", async () => {
		let lists = 0;
		const fetcher: Fetcher = async (url, options) => {
			if (!url.startsWith("https://github.com/"))
				return url.endsWith("/action.yml")
					? { status: 200, body: workflow("o/a@v1", "o/b@v1", "o/c@v1", "o/d@v1") }
					: { status: 404, body: "" };
			lists++;
			for (let i = 0; i < 14; i++)
				if (!options?.onText?.("x".repeat(100_000))) return { status: 200, body: "", error: "stopped at the size limit" };
			return { status: 200, body: "" };
		};
		const app = createApp({ fetcher });
		const get = (path: string) => route(new Request(`https://x.example${path}`), app);
		await get("/api/check?repo=a/b");
		await get("/api/check?repo=a/b");
		expect(lists).toBe(4);
		// Another repository with the same actions reuses the lists read in full, and reads the cut one again.
		await get("/api/check?repo=a/c");
		expect(lists).toBeGreaterThan(4);
		expect(lists).toBeLessThan(8);
	});
});

describe("scanner cost", () => {
	it("does not grow with the number of wanted names", () => {
		const list = pkt(sha("a"), "refs/pull/1/head").repeat(100_000);
		const time = (wanted: string[]) => {
			const runs = Array.from({ length: 7 }, () => {
				const start = performance.now();
				const scan = scanner(wanted);
				for (let i = 0; i < list.length; i += 16_384) scan.push(list.slice(i, i + 16_384));
				return performance.now() - start;
			});
			return Math.min(...runs);
		};
		const one = time(["v0"]);
		expect(time(Array.from({ length: 10 }, (_, i) => `v${i}`))).toBeLessThan(one * 3 + 2);
	});
});
