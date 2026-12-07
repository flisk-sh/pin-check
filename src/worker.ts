// Cloudflare Worker entry. Settings are constants in src/product; there are no secrets and no bindings.
import type { SharedCache } from "./core/checker";
import { limitedFetch } from "./core/fetch";
import { json, route } from "./core/http";
import { createApp } from "./product/app";
import { SITE } from "./product/site";

let app: ReturnType<typeof createApp> | undefined;

export default {
	async fetch(request: Request): Promise<Response> {
		app ??= createApp({
			fetcher: limitedFetch(SITE.userAgent),
			cache: (globalThis as { caches?: { default?: SharedCache } }).caches?.default,
		});
		try {
			return await route(request, app);
		} catch (error) {
			console.error(error);
			return json({ error: "Internal error" }, 500);
		}
	},
};
