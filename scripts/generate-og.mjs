import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "public", "og");
const MANIFEST_PATH = path.join(ROOT, "src", "utils", "og-manifest.ts");

const WIDTH = 1200;
const HEIGHT = 630;
const FONT_SANS = "DejaVu Sans, Ubuntu Sans, Liberation Sans, sans-serif";
const FONT_MONO = "DejaVu Sans Mono, Liberation Mono, monospace";

function readDotEnv() {
	const envPath = path.join(ROOT, ".env");
	if (!fs.existsSync(envPath)) return {};
	const map = {};
	for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq === -1) continue;
		const k = line.slice(0, eq).trim();
		let v = line.slice(eq + 1).trim();
		if (
			(v.startsWith('"') && v.endsWith('"')) ||
			(v.startsWith("'") && v.endsWith("'"))
		) {
			v = v.slice(1, -1);
		}
		map[k] = v;
	}
	return map;
}

function escapeXml(str) {
	return String(str)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function wrapText(text, maxChars, maxLines) {
	const words = String(text).trim().split(/\s+/).filter(Boolean);
	const lines = [];
	let current = "";
	let overflow = false;

	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		const candidate = current ? `${current} ${word}` : word;
		if (candidate.length <= maxChars) {
			current = candidate;
			continue;
		}
		if (lines.length === maxLines - 1) {
			overflow = true;
			break;
		}
		if (current) lines.push(current);
		current = word;
	}

	if (current) lines.push(current);
	if (overflow && lines.length > 0) {
		let last = lines[lines.length - 1];
		while (last.length > maxChars - 1 && last.length > 3) {
			last = last.slice(0, -1).trimEnd();
		}
		lines[lines.length - 1] = `${last.replace(/[.,;:!?-]+$/, "")}…`;
	}
	return lines;
}

function buildSvg({ badge, title, subtitle, footerRight }) {
	const titleLen = title.length;
	const fontSize = titleLen > 78 ? 44 : titleLen > 52 ? 50 : 58;
	const maxChars = titleLen > 78 ? 35 : titleLen > 52 ? 31 : 26;
	const lineHeight = Math.round(fontSize * 1.18);
	const titleLines = wrapText(title, maxChars, 3);
	const titleStartY = subtitle ? 215 : 245;

	const titleSvg = titleLines
		.map(
			(line, idx) =>
				`<text x="96" y="${titleStartY + idx * lineHeight}" font-family="${FONT_SANS}" font-size="${fontSize}" font-weight="700" fill="#171717" letter-spacing="-1">${escapeXml(line)}</text>`,
		)
		.join("\n  ");

	const subtitleStartY = titleStartY + titleLines.length * lineHeight + 28;
	const subtitleLines = subtitle ? wrapText(subtitle, 68, 2) : [];
	const subtitleSvg = subtitleLines
		.map(
			(line, idx) =>
				`<text x="96" y="${subtitleStartY + idx * 36}" font-family="${FONT_SANS}" font-size="24" font-weight="400" fill="#525252">${escapeXml(line)}</text>`,
		)
		.join("\n  ");

	const badgeText = badge.toUpperCase();
	const badgeWidth = Math.max(110, badgeText.length * 12 + 36);

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#fafafa"/>
  <!-- Outer frame rails matching site editorial layout -->
  <line x1="56" y1="0" x2="56" y2="${HEIGHT}" stroke="#e5e5e5" stroke-width="1"/>
  <line x1="${WIDTH - 56}" y1="0" x2="${WIDTH - 56}" y2="${HEIGHT}" stroke="#e5e5e5" stroke-width="1"/>
  <line x1="0" y1="56" x2="${WIDTH}" y2="56" stroke="#e5e5e5" stroke-width="1"/>
  <line x1="0" y1="${HEIGHT - 68}" x2="${WIDTH}" y2="${HEIGHT - 68}" stroke="#e5e5e5" stroke-width="1"/>
  <!-- Corner crosshairs -->
  <g stroke="#a3a3a3" stroke-width="1.5">
    <line x1="56" y1="49" x2="56" y2="63"/><line x1="49" y1="56" x2="63" y2="56"/>
    <line x1="${WIDTH - 56}" y1="49" x2="${WIDTH - 56}" y2="63"/><line x1="${WIDTH - 63}" y1="56" x2="${WIDTH - 49}" y2="56"/>
    <line x1="56" y1="${HEIGHT - 75}" x2="56" y2="${HEIGHT - 61}"/><line x1="49" y1="${HEIGHT - 68}" x2="63" y2="${HEIGHT - 68}"/>
    <line x1="${WIDTH - 56}" y1="${HEIGHT - 75}" x2="${WIDTH - 56}" y2="${HEIGHT - 61}"/><line x1="${WIDTH - 63}" y1="${HEIGHT - 68}" x2="${WIDTH - 49}" y2="${HEIGHT - 68}"/>
  </g>
  <!-- Top accent bar -->
  <rect x="96" y="100" width="44" height="5" rx="2.5" fill="#0066cc"/>
  <!-- Badge -->
  <rect x="156" y="88" width="${badgeWidth}" height="30" rx="15" fill="#e8f1fb"/>
  <text x="${156 + badgeWidth / 2}" y="108" text-anchor="middle" font-family="${FONT_MONO}" font-size="14" font-weight="600" fill="#0066cc" letter-spacing="1">${escapeXml(badgeText)}</text>
  <!-- Title -->
  ${titleSvg}
  <!-- Subtitle -->
  ${subtitleSvg}
  <!-- Footer -->
  <circle cx="110" cy="${HEIGHT - 34}" r="14" fill="#171717"/>
  <text x="110" y="${HEIGHT - 29}" text-anchor="middle" font-family="${FONT_SANS}" font-size="15" font-weight="700" fill="#fafafa">J</text>
  <text x="136" y="${HEIGHT - 28}" font-family="${FONT_SANS}" font-size="20" font-weight="600" fill="#171717">Jorel Van Os</text>
  <text x="278" y="${HEIGHT - 28}" font-family="${FONT_MONO}" font-size="16" fill="#6b6b6b">·  emdash.jorelv.workers.dev</text>
  <text x="${WIDTH - 96}" y="${HEIGHT - 28}" text-anchor="end" font-family="${FONT_MONO}" font-size="15" fill="#6b6b6b">${escapeXml(footerRight)}</text>
</svg>`;
}

async function renderCard(outPath, spec) {
	const svg = buildSvg(spec);
	await sharp(Buffer.from(svg))
		.png({ compressionLevel: 9 })
		.toFile(outPath);
}

function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (!token.startsWith("--")) continue;
		const key = token.slice(2);
		const next = argv[i + 1];
		if (next && !next.startsWith("--")) {
			args[key] = next;
			i++;
		} else {
			args[key] = true;
		}
	}
	return args;
}

function writeManifest(slugs) {
	const sorted = [...new Set(slugs)].sort();
	const lines = [
		"// Auto-generated by scripts/generate-og.mjs — do not edit manually.",
		"export const GENERATED_OG_SLUGS = new Set<string>([",
		...sorted.map((s) => `\t${JSON.stringify(s)},`),
		"]);",
		"",
	];
	fs.writeFileSync(MANIFEST_PATH, lines.join("\n"), "utf8");
}

function readExistingManifestSlugs() {
	if (!fs.existsSync(MANIFEST_PATH)) return [];
	const content = fs.readFileSync(MANIFEST_PATH, "utf8");
	const matches = content.match(/"([^"]+)"/g) ?? [];
	return matches.map((m) => JSON.parse(m));
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	fs.mkdirSync(OUT_DIR, { recursive: true });

	// Single-card mode for scripts/publish-note.mjs
	if (args.slug && args.title) {
		const slug = String(args.slug).trim();
		const badge =
			typeof args.badge === "string" && args.badge.trim()
				? args.badge.trim()
				: typeof args.tags === "string" && args.tags.trim()
					? args.tags.split(",")[0].trim()
					: "NOTE";
		const outPath = path.join(OUT_DIR, `${slug}.png`);
		await renderCard(outPath, {
			badge,
			title: String(args.title).trim(),
			subtitle: typeof args.excerpt === "string" ? args.excerpt.trim() : "",
			footerRight: "RAW .MD · MCP",
		});
		const existing = readExistingManifestSlugs();
		writeManifest([...existing, slug]);
		console.log(`Generated ${outPath}`);
		return;
	}

	// Full sync mode: default card + every published post
	const env = { ...readDotEnv(), ...process.env };
	const base = (env.EMDASH_URL || "https://emdash.jorelv.workers.dev").replace(
		/\/$/,
		"",
	);
	const headers = env.EMDASH_TOKEN
		? { Authorization: `Bearer ${env.EMDASH_TOKEN}` }
		: {};

	await renderCard(path.join(OUT_DIR, "default.png"), {
		badge: "OPEN KNOWLEDGE",
		title: "Jorel — Thoughts on cybersecurity",
		subtitle:
			"Free, ad-free, zero-tracking notes readable as HTML, RSS, JSON Feed, raw Markdown, or live via public MCP.",
		footerRight: "NO TRACKING · $0 ACCESS",
	});
	console.log("Generated public/og/default.png");

	// Use public MCP list_posts so card generation works cleanly even without admin token.
	const mcpRes = await fetch(`${base}/mcp`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			...headers,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "list_posts", arguments: { limit: 50 } },
		}),
	});
	if (!mcpRes.ok) {
		throw new Error(`Failed to fetch posts via /mcp: HTTP ${mcpRes.status}`);
	}
	const mcpJson = await mcpRes.json();
	const rawText = mcpJson?.result?.content?.[0]?.text ?? "[]";
	const posts = JSON.parse(rawText);

	const slugs = [];
	for (const post of posts) {
		const slug = post.slug;
		if (!slug || !/^[a-zA-Z0-9._-]+$/.test(slug)) continue;
		const badge =
			(Array.isArray(post.categories) && post.categories[0]) ||
			(Array.isArray(post.tags) && post.tags[0]) ||
			"CYBERSECURITY";
		const outPath = path.join(OUT_DIR, `${slug}.png`);
		await renderCard(outPath, {
			badge: badge.replaceAll("-", " "),
			title: post.title || slug,
			subtitle: post.excerpt || "",
			footerRight: post.publishedAt || "RAW .MD · MCP",
		});
		slugs.push(slug);
		console.log(`Generated public/og/${slug}.png`);
	}

	writeManifest(slugs);
	console.log(`Wrote ${MANIFEST_PATH} (${slugs.length} posts)`);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
