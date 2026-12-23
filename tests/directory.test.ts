import { describe, expect, it } from "bun:test";
import { route } from "../src/core/http";
import { createApp } from "../src/product/app";

const app = createApp({ fetcher: async () => ({ status: 404, body: "" }) });
const rpc = async (method: string, params?: object) =>
	(await (
		await route(
			new Request("https://x.example/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
			app,
		)
	).json()) as any;
const file = (path: string) => Bun.file(new URL(`../public/${path}`, import.meta.url));

describe("directory assets", () => {
	it("every tool has a title and is marked read only", async () => {
		const { tools } = (await rpc("tools/list")).result;
		expect(tools.length).toBe(1);
		for (const tool of tools) {
			expect(tool.title).toBeTruthy();
			expect(tool.annotations).toMatchObject({ title: tool.title, readOnlyHint: true });
		}
	});

	it("has a 512x512 PNG icon and a link to the shared privacy notice", async () => {
		const png = new DataView(await file("icon-512.png").arrayBuffer());
		expect([png.getUint32(0), png.getUint32(16), png.getUint32(20)]).toEqual([0x89504e47, 512, 512]);
		expect(await file("index.html").text()).toContain('href="https://flisk.si/privacy/"');
		expect(await file("_redirects").text()).toContain("/privacy https://flisk.si/privacy/ 301");
	});
});
