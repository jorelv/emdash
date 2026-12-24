import type { APIRoute } from "astro";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
	decodeSlug,
	getEmDashCollection,
	getEmDashEntry,
	getSiteSettings,
	getTaxonomyTerms,
	search,
} from "emdash";
import { z } from "zod";
import { formatPageMarkdown, formatPostMarkdown } from "../utils/markdown";
import { resolveBlogSiteIdentity } from "../utils/site-identity";

export const prerender = false;

const CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "POST, GET, OPTIONS",
	"Access-Control-Allow-Headers":
		"Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
	"Access-Control-Max-Age": "86400",
};

const READ_ONLY_ANNOTATIONS = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
} as const;

type AiSearchChunk = {
	text?: string;
	score?: number;
	item?: { key?: string };
};

type AiSearchNamespaceBinding = {
	get(name: string): {
		search(params: {
			messages: Array<{ role: string; content: string }>;
			ai_search_options?: { retrieval?: { max_num_results?: number } };
		}): Promise<{ chunks?: AiSearchChunk[] }>;
	};
};

function stripHighlightMarks(text: string): string {
	return text.replace(/<\/?mark>/gi, "");
}

function methodNotAllowedResponse(): Response {
	return new Response(
		JSON.stringify({
			jsonrpc: "2.0",
			error: {
				code: -32000,
				message:
					"Method not allowed. Use POST for stateless Streamable HTTP MCP requests.",
			},
			id: null,
		}),
		{
			status: 405,
			headers: {
				"Content-Type": "application/json",
				Allow: "POST, OPTIONS",
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
				...CORS_HEADERS,
			},
		},
	);
}

function buildPublicMcpServer(origin: string): McpServer {
	const server = new McpServer({
		name: "jorels-blog",
		version: "1.0.0",
	});

	server.registerTool(
		"search_site",
		{
			title: "Search Published Content",
			description:
				"Search published posts and pages using Cloudflare AI Search when indexed, with automatic fallback to full-text search.",
			inputSchema: {
				query: z
					.string()
					.min(1)
					.max(500)
					.describe("Search query across published notes and pages."),
				limit: z
					.number()
					.int()
					.min(1)
					.max(20)
					.optional()
					.describe("Maximum results to return (default 8, max 20)."),
			},
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ query, limit = 8 }) => {
			try {
				// @ts-expect-error cloudflare:workers is provided by the Workers runtime
				const cfWorkers = await import("cloudflare:workers").catch(() => null);
				const aiSearch = (
					cfWorkers?.env as { AI_SEARCH?: AiSearchNamespaceBinding } | undefined
				)?.AI_SEARCH;

				if (aiSearch) {
					const results = await aiSearch.get("emdash").search({
						messages: [{ role: "user", content: query }],
						ai_search_options: {
							retrieval: { max_num_results: limit },
						},
					});
					const chunks = results?.chunks ?? [];
					if (chunks.length > 0) {
						return {
							content: [
								{
									type: "text" as const,
									text: chunks
										.map((chunk) => {
											const source = chunk.item?.key ?? "unknown";
											const score =
												typeof chunk.score === "number"
													? chunk.score.toFixed(3)
													: "n/a";
											return `<result source="${source}" score="${score}">\n${chunk.text ?? ""}\n</result>`;
										})
										.join("\n\n"),
								},
							],
						};
					}
				}
			} catch {
				// AI Search may not be indexed yet — fall back transparently to D1 FTS.
			}

			const { items } = await search(query, {
				collections: ["posts", "pages"],
				limit,
			});

			if (items.length === 0) {
				return {
					content: [
						{
							type: "text" as const,
							text: `No published content matched "${query}".`,
						},
					],
				};
			}

			const formatted = items.map((item) => {
				const slug = item.slug ?? item.id;
				const prefix = item.collection === "pages" ? "pages" : "posts";
				return {
					title: item.title ?? slug,
					collection: item.collection,
					slug,
					url: `${origin}/${prefix}/${slug}`,
					markdownUrl: `${origin}/${prefix}/${slug}.md`,
					snippet: item.snippet ? stripHighlightMarks(item.snippet) : undefined,
				};
			});

			return {
				content: [
					{
						type: "text" as const,
						text: JSON.stringify(formatted, null, 2),
					},
				],
			};
		},
	);

	server.registerTool(
		"list_posts",
		{
			title: "List Published Posts",
			description:
				"List published blog posts newest-first, optionally filtered by tag or category slug.",
			inputSchema: {
				limit: z
					.number()
					.int()
					.min(1)
					.max(50)
					.optional()
					.describe("Maximum number of posts to return (default 20, max 50)."),
				tag: z
					.string()
					.max(100)
					.optional()
					.describe("Optional tag slug to filter by."),
				category: z
					.string()
					.max(100)
					.optional()
					.describe("Optional category slug to filter by."),
			},
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ limit = 20, tag, category }) => {
			const where: Record<string, string> = {};
			if (tag) where.tag = tag;
			if (category) where.category = category;

			const { entries: posts } = await getEmDashCollection("posts", {
				orderBy: { published_at: "desc" },
				limit,
				...(Object.keys(where).length > 0 ? { where } : {}),
			});

			const summary = posts.map((post) => ({
				title: post.data.title ?? post.id,
				slug: post.id,
				publishedAt: post.data.publishedAt
					? post.data.publishedAt.toISOString().split("T")[0]
					: null,
				excerpt: post.data.excerpt ?? null,
				tags: (post.data.terms?.tag ?? []).map((t) => t.slug),
				categories: (post.data.terms?.category ?? []).map((c) => c.slug),
				url: `${origin}/posts/${post.id}`,
				markdownUrl: `${origin}/posts/${post.id}.md`,
			}));

			return {
				content: [
					{
						type: "text" as const,
						text: JSON.stringify(summary, null, 2),
					},
				],
			};
		},
	);

	server.registerTool(
		"get_post",
		{
			title: "Get Published Post",
			description:
				"Fetch the full Markdown content and metadata for a single published post by slug.",
			inputSchema: {
				slug: z
					.string()
					.min(1)
					.max(200)
					.describe("Post slug (for example, 'securing-entra-tier-0-roles')."),
			},
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ slug }) => {
			const decoded = decodeSlug(slug);
			if (!decoded) {
				return {
					isError: true,
					content: [{ type: "text" as const, text: "Invalid post slug." }],
				};
			}

			const { entry: post } = await getEmDashEntry("posts", decoded);
			if (!post) {
				return {
					isError: true,
					content: [{ type: "text" as const, text: "Post not found." }],
				};
			}

			const tags = (post.data.terms?.tag ?? []).map((t) => ({ label: t.label }));
			return {
				content: [
					{
						type: "text" as const,
						text: formatPostMarkdown(post, { origin, tags }),
					},
				],
			};
		},
	);

	server.registerTool(
		"get_page",
		{
			title: "Get Published Page",
			description:
				"Fetch the full Markdown content for a published page (defaults to 'about').",
			inputSchema: {
				slug: z
					.string()
					.min(1)
					.max(200)
					.optional()
					.describe("Page slug (defaults to 'about')."),
			},
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ slug = "about" }) => {
			const decoded = decodeSlug(slug);
			if (!decoded) {
				return {
					isError: true,
					content: [{ type: "text" as const, text: "Invalid page slug." }],
				};
			}

			const { entry: page } = await getEmDashEntry("pages", decoded);
			if (!page) {
				return {
					isError: true,
					content: [{ type: "text" as const, text: "Page not found." }],
				};
			}

			return {
				content: [
					{
						type: "text" as const,
						text: formatPageMarkdown(page, { origin }),
					},
				],
			};
		},
	);

	server.registerTool(
		"get_full_context",
		{
			title: "Get Full Site Context",
			description:
				"Return the complete published library (About/pages and all posts) as a single Markdown document, matching /llms-full.txt.",
			inputSchema: {},
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async () => {
			const [settings, postsResult, pagesResult] = await Promise.all([
				getSiteSettings(),
				getEmDashCollection("posts", { orderBy: { published_at: "desc" } }),
				getEmDashCollection("pages"),
			]);
			const { siteTitle, siteTagline } = resolveBlogSiteIdentity(settings);

			const sections: string[] = [
				`# ${siteTitle} — Complete Site Context`,
				"",
				`> ${siteTagline}`,
				"",
				`Total posts: ${postsResult.entries.length}`,
				`Total pages: ${pagesResult.entries.length}`,
				`Index: ${origin}/llms.txt`,
			];

			for (const page of pagesResult.entries) {
				sections.push("", "---", "", formatPageMarkdown(page, { origin }).trimEnd());
			}
			for (const post of postsResult.entries) {
				const tags = (post.data.terms?.tag ?? []).map((t) => ({ label: t.label }));
				sections.push(
					"",
					"---",
					"",
					formatPostMarkdown(post, { origin, tags }).trimEnd(),
				);
			}
			sections.push("", "---", "# END OF DOCUMENT");

			return {
				content: [
					{
						type: "text" as const,
						text: sections.join("\n"),
					},
				],
			};
		},
	);

	server.registerTool(
		"list_tags",
		{
			title: "List Tags and Categories",
			description:
				"List all published tags and categories along with their post counts.",
			inputSchema: {},
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async () => {
			const [tags, categories] = await Promise.all([
				getTaxonomyTerms("tag", { includeCounts: true }),
				getTaxonomyTerms("category", { includeCounts: true }),
			]);

			return {
				content: [
					{
						type: "text" as const,
						text: JSON.stringify(
							{
								tags: tags.map((t) => ({
									slug: t.slug,
									label: t.label,
									count: t.count ?? 0,
								})),
								categories: categories.map((c) => ({
									slug: c.slug,
									label: c.label,
									count: c.count ?? 0,
								})),
							},
							null,
							2,
						),
					},
				],
			};
		},
	);

	return server;
}

export const OPTIONS: APIRoute = async () => {
	return new Response(null, {
		status: 204,
		headers: CORS_HEADERS,
	});
};

export const GET: APIRoute = async ({ request, redirect }) => {
	const accept = request.headers.get("accept") ?? "";
	if (accept.includes("text/html")) {
		return redirect("/ai", 302);
	}
	return methodNotAllowedResponse();
};

export const DELETE: APIRoute = async () => methodNotAllowedResponse();

export const POST: APIRoute = async ({ request, url }) => {
	const server = buildPublicMcpServer(url.origin);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});

	try {
		await server.connect(transport);

		// Some MCP clients and curl omit text/event-stream in Accept even for JSON responses.
		const accept = request.headers.get("accept") ?? "";
		let mcpRequest = request;
		if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
			const headers = new Headers(request.headers);
			headers.set("Accept", "application/json, text/event-stream");
			mcpRequest = new Request(request.url, {
				method: request.method,
				headers,
				body: await request.arrayBuffer(),
			});
		}

		const response = await transport.handleRequest(mcpRequest);
		const headers = new Headers(response.headers);
		for (const [key, value] of Object.entries(CORS_HEADERS)) {
			headers.set(key, value);
		}
		headers.set("Cache-Control", "no-store");
		headers.set("X-Content-Type-Options", "nosniff");

		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	} catch (error) {
		console.error("[Public MCP Error]", error);
		return new Response(
			JSON.stringify({
				jsonrpc: "2.0",
				error: {
					code: -32603,
					message: "Internal server error",
				},
				id: null,
			}),
			{
				status: 500,
				headers: {
					"Content-Type": "application/json",
					"Cache-Control": "no-store",
					"X-Content-Type-Options": "nosniff",
					...CORS_HEADERS,
				},
			},
		);
	} finally {
		await transport.close().catch(() => {});
		await server.close().catch(() => {});
	}
};
