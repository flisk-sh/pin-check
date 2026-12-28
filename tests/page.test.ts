// The script and the page belong together: every element the script asks for is there.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
const html = read("index.html");

test("every id the script asks for is in the page", () => {
	const ids = Array.from(read("app.js").matchAll(/\$\("([\w-]+)"\)/g), (m) => m[1]);
	expect(ids).toContain("shown");
	for (const id of ids) expect(html).toContain(`id="${id}"`);
});

test("the page puts text in as text", () => {
	expect(read("app.js")).not.toMatch(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML/);
});
