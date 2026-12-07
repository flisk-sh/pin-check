import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { limitedFetch } from "../src/core/fetch";

describe("limitedFetch", () => {
	let stub: { mockRestore(): void } | undefined;
	afterEach(() => stub?.mockRestore());
	const answer = (response: () => Promise<Response>) => {
		stub = spyOn(globalThis, "fetch").mockImplementation(response as unknown as typeof fetch);
	};
	const get = (url = "https://github.com/x") => limitedFetch("t")(url, { maxBytes: 10 });

	it("only reaches the two hosts", async () => {
		expect((await get("https://example.com/")).error).toBe("address not allowed");
		expect((await get("http://github.com/")).error).toBe("address not allowed");
	});

	it("limits size, returns redirects and survives failures", async () => {
		answer(async () => new Response("x".repeat(11)));
		expect((await get()).error).toContain("longer than");
		answer(async () => new Response(null, { status: 301, headers: { location: "/y" } }));
		expect(await get()).toMatchObject({ status: 301, location: "/y" });
		answer(async () => Promise.reject(new Error("no")));
		expect((await get()).error).toBe("no answer");
	});

	it("hands the body to onText and stops when told", async () => {
		answer(async () => new Response("abc"));
		let seen = "";
		const whole = await limitedFetch("t")("https://github.com/x", { onText: (t) => { seen += t; return true; } });
		expect([seen, whole.body, whole.error]).toEqual(["abc", "", undefined]);
		answer(async () => new Response("abc"));
		expect((await limitedFetch("t")("https://github.com/x", { onText: () => false })).error).toContain("size limit");
	});
});
