// A GET to one of the two fixed hosts, with a time limit and a size limit. Visitors never choose the host, so there is
// no address to vet; redirects are returned to the caller instead of followed.

export const ALLOWED_HOSTS = ["github.com", "raw.githubusercontent.com"];

export interface Fetched {
	status: number;
	body: string;
	location?: string;
	/** Set when there was no usable answer: timeout, connection failure, body over the limit. */
	error?: string;
}

export interface FetchOptions {
	maxBytes?: number;
	timeoutMs?: number;
	/** Takes the body piece by piece instead of keeping it; false stops the download. */
	onText?: (text: string) => boolean;
}

export type Fetcher = (url: string, options?: FetchOptions) => Promise<Fetched>;

export const limitedFetch =
	(userAgent: string): Fetcher =>
	async (url, { maxBytes = 100_000, timeoutMs = 5000, onText } = {}) => {
		const target = new URL(url);
		if (target.protocol !== "https:" || !ALLOWED_HOSTS.includes(target.hostname))
			return { status: 0, body: "", error: "address not allowed" };
		try {
			const response = await fetch(target, {
				redirect: "manual",
				signal: AbortSignal.timeout(timeoutMs),
				headers: { "user-agent": userAgent, accept: "*/*" },
			});
			const location = response.headers.get("location") ?? undefined;
			if (response.status !== 200 || !response.body) {
				await response.body?.cancel();
				return { status: response.status, body: "", location };
			}
			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let body = "";
			let size = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return { status: 200, body: body + decoder.decode() };
				size += value.byteLength;
				if (size > maxBytes) {
					await reader.cancel();
					return { status: 200, body: "", error: `longer than ${maxBytes} bytes` };
				}
				const text = decoder.decode(value, { stream: true });
				if (!onText) body += text;
				else if (!onText(text)) {
					await reader.cancel();
					return { status: 200, body: "", error: "stopped at the size limit" };
				}
			}
		} catch {
			return { status: 0, body: "", error: "no answer" };
		}
	};
