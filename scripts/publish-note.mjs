import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { markdownToPortableText } from "emdash/client";

const ROOT = process.cwd();

function printHelp() {
	console.log(`Usage: npm run publish-note -- [options]

Publish a Markdown note directly to EmDash, attach the Jorel Van Os byline,
assign category/tags, generate a fallback OG card, and purge route cache.

Options:
  --file <path.md>      Read Markdown (with optional YAML frontmatter) from file
  --stdin               Read Markdown from stdin
  --title <text>        Override post title (required if missing in frontmatter)
  --slug <slug>         Override post slug (default: slugified title)
  --excerpt <text>      Override short excerpt
  --category <slug>     Category slug (e.g. ai-security, identity, threats, privacy-resilience)
  --tags <a,b,c>        Comma-separated tag slugs (missing tags are created automatically)
  --date <YYYY-MM-DD>   Optional publish date override
  --image <path>        Optional featured image file to upload
  --draft               Save as draft instead of publishing immediately
  --help                Show this help message
`);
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

function slugify(input) {
	return String(input)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 96);
}

function parseFrontmatter(raw) {
	const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
	if (!match) return { meta: {}, body: raw.trim() };

	const meta = {};
	for (const line of match[1].split(/\r?\n/)) {
		const idx = line.indexOf(":");
		if (idx === -1) continue;
		const key = line.slice(0, idx).trim();
		let val = line.slice(idx + 1).trim();
		if (val.startsWith("[") && val.endsWith("]")) {
			meta[key] = val
				.slice(1, -1)
				.split(",")
				.map((s) => s.trim().replace(/^["']|["']$/g, ""))
				.filter(Boolean);
		} else {
			meta[key] = val.replace(/^["']|["']$/g, "");
		}
	}
	return { meta, body: match[2].trim() };
}

function mimeForExt(filePath) {
	const ext = path.extname(filePath).toLowerCase();
	if (ext === ".png") return "image/png";
	if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
	if (ext === ".webp") return "image/webp";
	if (ext === ".gif") return "image/gif";
	return "application/octet-stream";
}

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) {
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		printHelp();
		return;
	}

	const env = { ...readDotEnv(), ...process.env };
	const base = (env.EMDASH_URL || "").replace(/\/$/, "");
	const token = env.EMDASH_TOKEN || "";
	if (!base || !token) {
		throw new Error("Missing EMDASH_URL or EMDASH_TOKEN in .env or environment.");
	}

	let raw = "";
	if (args.file) {
		raw = fs.readFileSync(String(args.file), "utf8");
	} else if (args.stdin) {
		raw = await readStdin();
	} else {
		printHelp();
		process.exit(1);
	}

	const { meta, body } = parseFrontmatter(raw);
	const title = String(args.title || meta.title || "").trim();
	if (!title) throw new Error("Post title is required (--title or frontmatter).");
	if (!body) throw new Error("Post Markdown body is empty.");

	const slug = slugify(args.slug || meta.slug || title);
	const excerpt = String(args.excerpt || meta.excerpt || "").trim();
	const category = String(args.category || meta.category || "").trim();
	const rawTags = args.tags
		? String(args.tags).split(",")
		: Array.isArray(meta.tags)
			? meta.tags
			: typeof meta.tags === "string"
				? meta.tags.split(",")
				: [];
	const tagSlugs = rawTags.map((t) => slugify(t)).filter(Boolean);
	const draft = Boolean(args.draft);

	async function api(method, apiPath, payload) {
		const res = await fetch(`${base}${apiPath}`, {
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
			},
			...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
		});
		const text = await res.text();
		let json;
		try {
			json = JSON.parse(text);
		} catch {
			json = { raw: text };
		}
		if (!res.ok) {
			throw new Error(`${method} ${apiPath} -> HTTP ${res.status}: ${JSON.stringify(json)}`);
		}
		return json;
	}

	// Optional featured image upload
	let featuredImage = undefined;
	if (args.image) {
		const imgPath = String(args.image);
		const bytes = fs.readFileSync(imgPath);
		const form = new FormData();
		form.append(
			"file",
			new Blob([bytes], { type: mimeForExt(imgPath) }),
			path.basename(imgPath),
		);
		const uploadRes = await fetch(`${base}/_emdash/api/media`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
			body: form,
		});
		if (!uploadRes.ok) {
			throw new Error(`Image upload failed: HTTP ${uploadRes.status}`);
		}
		const uploadJson = await uploadRes.json();
		const media = uploadJson.data?.media ?? uploadJson.data?.item ?? uploadJson.data;
		if (media?.id) {
			featuredImage = {
				id: media.id,
				alt: title,
				...(media.storageKey ? { meta: { storageKey: media.storageKey } } : {}),
			};
		}
	}

	// Look up Jorel Van Os byline if it exists
	let bylineId = null;
	try {
		const bylinesRes = await api("GET", "/_emdash/api/admin/bylines?limit=20");
		const list = bylinesRes.data?.items ?? bylinesRes.data ?? [];
		const match = list.find((b) => b.slug === "jorel-van-os");
		if (match?.id) bylineId = match.id;
	} catch {
		// Continue even if byline lookup fails.
	}

	const content = markdownToPortableText(body);
	const data = {
		title,
		content,
		...(excerpt ? { excerpt } : {}),
		...(featuredImage ? { featured_image: featuredImage } : {}),
	};

	const created = await api("POST", "/_emdash/api/content/posts", {
		slug,
		status: draft ? "draft" : "published",
		data,
		...(bylineId ? { bylines: [{ bylineId, sortOrder: 0 }] } : {}),
	});
	const postId = created.data?.item?.id ?? created.data?.id;
	console.log(`Created post: ${slug} (id=${postId}, status=${draft ? "draft" : "published"})`);

	// Helper to ensure term exists and return ID
	async function ensureTerm(taxonomy, termSlug) {
		try {
			const existing = await api("GET", `/_emdash/api/taxonomies/${taxonomy}/terms/${termSlug}`);
			const term = existing.data?.term ?? existing.data;
			if (term?.id) return term.id;
		} catch {
			// Create missing term cleanly
		}
		const label = termSlug
			.split("-")
			.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
			.join(" ");
		const res = await api("POST", `/_emdash/api/taxonomies/${taxonomy}/terms`, {
			slug: termSlug,
			label,
		});
		const term = res.data?.term ?? res.data;
		return term.id;
	}

	if (postId && category) {
		const catId = await ensureTerm("category", slugify(category));
		await api("POST", `/_emdash/api/content/posts/${postId}/terms/category`, {
			termIds: [catId],
		});
		console.log(`Assigned category: ${category}`);
	}

	if (postId && tagSlugs.length > 0) {
		const tagIds = [];
		for (const t of tagSlugs) {
			tagIds.push(await ensureTerm("tag", t));
		}
		await api("POST", `/_emdash/api/content/posts/${postId}/terms/tag`, {
			termIds: tagIds,
		});
		console.log(`Assigned tags: ${tagSlugs.join(", ")}`);
	}

	// Optional publish date note
	const dateOverride = String(args.date || meta.date || "").trim();
	if (dateOverride && /^\d{4}-\d{2}-\d{2}$/.test(dateOverride) && postId) {
		console.log(`Note: backdating published_at to ${dateOverride} can be set via D1 if needed.`);
	}

	// Generate static fallback OG PNG card when no featured image was supplied
	if (!featuredImage && !draft) {
		try {
			execFileSync(
				process.execPath,
				[
					path.join(ROOT, "scripts", "generate-og.mjs"),
					"--slug",
					slug,
					"--title",
					title,
					"--excerpt",
					excerpt,
					"--badge",
					category || tagSlugs[0] || "NOTE",
				],
				{ stdio: "inherit" },
			);
			console.log("Generated static OG card. Run `npm run deploy` when convenient to serve it.");
		} catch (err) {
			console.warn("Skipped OG card generation:", err.message);
		}
	}

	// Purge EmDash route cache
	try {
		await api("POST", "/_emdash/api/cache/invalidate", { all: true });
		console.log("Invalidated route cache.");
	} catch {
		console.log("Run `npx emdash cache invalidate --all` to refresh cached pages.");
	}

	console.log(`\nLive URL:      ${base}/posts/${slug}`);
	console.log(`Markdown URL:  ${base}/posts/${slug}.md`);
}

main().catch((err) => {
	console.error(err.message || err);
	process.exit(1);
});
