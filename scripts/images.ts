// Draws the PNG icons (a push pin) with no image library. Run: bun scripts/images.ts
import { deflateSync } from "node:zlib";

type Rect = [x: number, y: number, w: number, h: number, rgb: number];

function crc(bytes: Uint8Array): number {
	let c = ~0;
	for (const byte of bytes) {
		c ^= byte;
		for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
	}
	return ~c >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
	const body = Buffer.concat([Buffer.from(type), data]);
	const out = Buffer.alloc(body.length + 8);
	out.writeUInt32BE(data.length, 0);
	body.copy(out, 4);
	out.writeUInt32BE(crc(body), out.length - 4);
	return out;
}

function png(width: number, height: number, rects: Rect[]): Buffer {
	const raw = Buffer.alloc(height * (width * 3 + 1));
	for (const [x, y, w, h, rgb] of rects)
		for (let row = y; row < y + h; row++)
			for (let col = x; col < x + w; col++)
				raw.writeUIntBE(rgb, row * (width * 3 + 1) + 1 + col * 3, 3);
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", new Uint8Array()),
	]);
}

// A pin on a 180 unit grid: head, neck, collar and needle.
const PIN: Rect[] = [
	[60, 30, 60, 16, 0xffffff],
	[72, 46, 36, 40, 0xffffff],
	[50, 86, 80, 18, 0xffffff],
	[85, 104, 10, 48, 0xffffff],
];
const icon = (size: number) => {
	const k = (n: number) => Math.round((n * size) / 180);
	return png(size, size, [
		[0, 0, size, size, 0x1d4ed8],
		...PIN.map(([x, y, w, h, rgb]): Rect => [k(x), k(y), k(w), k(h), rgb]),
	]);
};
await Bun.write("public/apple-touch-icon.png", icon(180));
await Bun.write("plugins/pin-check/.claude-plugin/icon.png", icon(180));
await Bun.write("public/icon-512.png", icon(512));
