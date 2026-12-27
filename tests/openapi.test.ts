// public/openapi.json and public/llms.txt are files, so Cloudflare serves them without running the Worker. These tests keep the
// description true: the same addresses as in the code, and answers of the shape it names.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CHECKS_A_DAY } from "../src/core/daily";
import type { Fetcher } from "../src/core/fetch";
import { route } from "../src/core/http";
import { createApp } from "../src/product/app";
import { SITE } from "../src/product/site";
import { doc, expectDescribed } from "./core/described";

test("the description names every API address, and no other", () => {
	const app = createApp({ fetcher: async () => ({ status: 404, body: "" }) });
	expect(Object.keys(doc.paths).sort()).toEqual(Object.keys(app.api).sort());
	expect(doc.openapi).toBe("3.1.0");
	expect(doc.servers).toEqual([{ url: new URL(SITE.url).origin }]);
	expect(doc.info.description).toContain(`${CHECKS_A_DAY} a day`);
});

test("llms.txt links the description", () => {
	const text = readFileSync(new URL("../public/llms.txt", import.meta.url), "utf8");
	expect(text).toContain(`${new URL(SITE.url).origin}/openapi.json`);
});

const sha = "1".repeat(40);
const WORKFLOW = `jobs:\n  a:\n    steps:\n      - uses: a/b@v1\n      - uses: a/b@${sha}\n      - uses: ./local\n      - uses: docker://alpine:3\n      - uses: a/b@\${{ x }}\n`;

test("every answer is described", async () => {
	let wait = 0;
	let status = 200;
	const fetcher: Fetcher = async (url, options) => {
		if (url.startsWith("https://github.com/")) {
			options?.onText?.(`003f${sha} HEAD\0multi_ack\n003f${sha} refs/tags/v1\n0000`);
			return { status: 200, body: "" };
		}
		if (status !== 200) return { status, body: "" };
		return url.endsWith("/ci.yml") ? { status: 200, body: WORKFLOW } : { status: 404, body: "" };
	};
	const app = createApp({ fetcher, dayWait: async () => wait });
	const get = (repo: string) => route(new Request(`https://x.example/api/check?repo=${repo}`), app);
	const report = await expectDescribed(await get("a/b"), "/api/check", 200);
	expect(report.findings.some((f: { replacement?: string }) => f.replacement)).toBe(true);
	expect(Object.values(report.counts).every((n) => (n as number) > 0)).toBe(true);
	await expectDescribed(await get("nope"), "/api/check", 400);
	status = 500;
	await expectDescribed(await get("a/down"), "/api/check", 502);
	wait = 60;
	await expectDescribed(await get("a/new"), "/api/check", 429);
	const pasted = { name: "check_actions", arguments: { files: [{ name: "ci.yml", content: "on: push" }] } };
	const said = await route(
		new Request("https://x.example/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: pasted }) }),
		app,
	);
	expect(((await said.json()) as any).result.content[0].text).toContain("used up the new checks of today");
});
