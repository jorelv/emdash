import type { APIRoute } from "astro";
import { search } from "emdash";
import { estimateMarkdownTokens } from "../../utils/markdown";

export const prerender = false;

const CONTENT_SIGNAL = "search=yes, ai-input=yes, ai-train=yes";

const BASE_HEADERS: Record<string, string> = {
	"Content-Type": "text/markdown; charset=utf-8",
	"X-Content-Type-Options": "nosniff",
	"Content-Signal": CONTENT_SIGNAL,
	"Access-Control-Allow-Origin": "*",
	"Cache-Control": "public, max-age=300",
};

type AiSearchChunk = {
	text?: string;
	score?: number;
	item?: {
		key?: string;
		metadata?: Record<string, unknown>;
	};
};

type AiSearchNamespaceBinding = {
	get(name: string): {
		search(params: {
			messages: Array<{ role: string; content: string }>;
			ai_search_options?: { retrieval?: { max_num_results?: number } };
		}): Promise<{ chunks?: AiSearchChunk[] }>;
	};
};

function decodeHtmlEntities(text: string): string {
	return text
		.replace(/&#(\d+);/g, (_, code: string) => {
			const num = Number.parseInt(code, 10);
			return Number.isFinite(num) && num >= 0 && num <= 0x10ffff
				? String.fromCodePoint(num)
				: "";
		})
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'");
}

function stripHighlightMarks(text: string): string {
	return decodeHtmlEntities(text.replace(/<\/?mark>/gi, "")).trim();
}

function toSafeRelativePath(rawUrl: unknown, origin: string): string | null {
	if (typeof rawUrl !== "string") return null;
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
	try {
		const parsed = new URL(trimmed);
		if (parsed.origin === origin && parsed.pathname.startsWith("/")) {
			return `${parsed.pathname}${parsed.search}`;
		}
	} catch {
		return null;
	}
	return null;
}

function toMarkdownUrl(relativePath: string): string {
	const pathOnly = relativePath.split(/[?#]/)[0] || relativePath;
	if (pathOnly.endsWith(".md")) return pathOnly;
	const trimmed = pathOnly.length > 1 ? pathOnly.replace(/\/$/, "") : pathOnly;
	return `${trimmed}.md`;
}

function markdownOut(body: string, status = 200): Response {
	return new Response(body, {
		status,
		headers: {
			...BASE_HEADERS,
			"x-markdown-tokens": String(estimateMarkdownTokens(body)),
		},
	});
}

export const OPTIONS: APIRoute = async () =>
	new Response(null, {
		status: 204,
		headers: {
			"Access-Control-Allow-Origin": "*",
			"Access-Control-Allow-Methods": "GET, OPTIONS",
			"Access-Control-Max-Age": "86400",
		},
	});

export const GET: APIRoute = async ({ url }) => {
	const origin = url.origin;
	const query = (url.searchParams.get("q") ?? "").trim().slice(0, 300);
	const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "8", 10);
	const limit = Number.isFinite(rawLimit)
		? Math.min(Math.max(rawLimit, 1), 10)
		: 8;

	if (!query) {
		return markdownOut(
			[
				"# Search for Agents",
				"",
				"Query this site's published cybersecurity notes in Markdown with:",
				"",
				`\`GET ${origin}/.well-known/search?q={query}&limit={1..10}\``,
				"",
				"## Open Interfaces",
				"",
				`- Index: ${origin}/llms.txt`,
				`- Full context: ${origin}/llms-full.txt`,
				`- Public read-only MCP: ${origin}/mcp`,
				`- Human hub & Q&A: ${origin}/ai`,
				"",
			].join("\n"),
		);
	}

	const sections: string[] = [`# Search results for "${query}"`, ""];

	// Prefer Cloudflare AI Search semantic/hybrid retrieval.
	try {
		// @ts-expect-error cloudflare:workers is provided by the Workers runtime
		const cfWorkers = await import("cloudflare:workers").catch(() => null);
		const aiSearch = (
			cfWorkers?.env as { AI_SEARCH?: AiSearchNamespaceBinding } | undefined
		)?.AI_SEARCH;

		if (aiSearch) {
			const result = await aiSearch.get("emdash").search({
				messages: [{ role: "user", content: query }],
				ai_search_options: { retrieval: { max_num_results: limit } },
			});
			const chunks = result?.chunks ?? [];
			if (chunks.length > 0) {
				const seen = new Set<string>();
				for (const chunk of chunks) {
					const meta = chunk.item?.metadata ?? {};
					const rawPath = meta.url ?? (chunk.item?.key ? `/${chunk.item.key.replace(/^\//, "")}` : null);
					const relPath = toSafeRelativePath(rawPath, origin);
					const dedupeKey = relPath ?? chunk.item?.key ?? chunk.text?.slice(0, 80) ?? "";
					if (!dedupeKey || seen.has(dedupeKey)) continue;
					seen.add(dedupeKey);

					const title =
						typeof meta.title === "string" && meta.title.trim()
							? decodeHtmlEntities(meta.title).trim()
							: relPath ?? "Match";
					const score =
						typeof chunk.score === "number" && Number.isFinite(chunk.score)
							? ` (score: ${chunk.score.toFixed(3)})`
							: "";
					const text =
						typeof chunk.text === "string" && chunk.text.trim()
							? chunk.text.trim()
							: typeof meta.excerpt === "string"
								? decodeHtmlEntities(meta.excerpt).trim()
								: "";

					sections.push(`## ${title}${score}`);
					if (relPath) {
						sections.push(`- URL: ${origin}${relPath}`);
						sections.push(`- Markdown: ${origin}${toMarkdownUrl(relPath)}`);
					}
					if (text) {
						sections.push("", text);
					}
					sections.push("");
				}
				return markdownOut(sections.join("\n"));
			}
		}
	} catch {
		// Fall back cleanly to D1 full-text search.
	}

	const { items } = await search(query, {
		collections: ["posts", "pages"],
		limit,
	});

	if (items.length === 0) {
		sections.push("No published content matched this query.");
		sections.push("", `Browse the full index at ${origin}/llms.txt`);
		return markdownOut(`${sections.join("\n")}\n`);
	}

	for (const item of items) {
		const slug = item.slug ?? item.id;
		const prefix = item.collection === "pages" ? "pages" : "posts";
		const relPath = `/${prefix}/${slug}`;
		sections.push(`## ${item.title ?? slug}`);
		sections.push(`- URL: ${origin}${relPath}`);
		sections.push(`- Markdown: ${origin}${relPath}.md`);
		if (item.snippet) {
			sections.push("", stripHighlightMarks(item.snippet));
		}
		sections.push("");
	}

	return markdownOut(sections.join("\n"));
};
