import type { APIRoute } from "astro";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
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
import { askNotes } from "../utils/ask-notes";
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

const DISCUSS_POST_PROMPT_PREFIX =
	"Please review this note by Jorel for context, and let me know when you're ready to discuss the ideas in it:\n\n";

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

async function buildFullContextMarkdown(origin: string): Promise<string> {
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
	return sections.join("\n");
}

async function buildSiteIndexText(origin: string): Promise<string> {
	const [settings, postsResult, pagesResult] = await Promise.all([
		getSiteSettings(),
		getEmDashCollection("posts", { orderBy: { published_at: "desc" } }),
		getEmDashCollection("pages"),
	]);
	const { siteTitle, siteTagline } = resolveBlogSiteIdentity(settings);

	const lines: string[] = [
		`# ${siteTitle}`,
		"",
		`> ${siteTagline}`,
		"",
		"## Full Context",
		"",
		`- [All Posts and Pages (llms-full.txt)](${origin}/llms-full.txt): Complete plain-text Markdown export of all published content.`,
		`- [Search for Agents API](${origin}/.well-known/search?q={query}): Keyword and semantic search returning Markdown results.`,
		`- [Use with AI & Grounded Q&A](${origin}/ai): Ask questions across all notes or connect your AI client.`,
		`- [Public Read-Only MCP Server](${origin}/mcp): Stateless Streamable HTTP MCP endpoint exposing tools, resources, and prompts (no auth required).`,
		`- [RSS Feed](${origin}/rss.xml): Latest published posts in full-text RSS 2.0 format.`,
		`- [JSON Feed](${origin}/feed.json): Full-text posts in JSON Feed 1.1 format.`,
	];

	if (pagesResult.entries.length > 0) {
		lines.push("", "## Pages", "");
		for (const page of pagesResult.entries) {
			const slug = page.data.slug || page.id;
			lines.push(`- [${page.data.title ?? slug}](${origin}/pages/${slug}.md)`);
		}
	}

	if (postsResult.entries.length > 0) {
		lines.push("", "## Posts", "");
		for (const post of postsResult.entries) {
			const title = post.data.title ?? post.id;
			const excerpt = post.data.excerpt ? `: ${post.data.excerpt}` : "";
			lines.push(`- [${title}](${origin}/posts/${post.id}.md)${excerpt}`);
		}
	}

	return `${lines.join("\n")}\n`;
}

async function retrieveContextText(
	query: string,
	origin: string,
	limit = 8,
): Promise<string | null> {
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
				return chunks
					.map((chunk) => {
						const source = chunk.item?.key ?? "unknown";
						const score =
							typeof chunk.score === "number" ? chunk.score.toFixed(3) : "n/a";
						return `<result source="${source}" score="${score}">\n${chunk.text ?? ""}\n</result>`;
					})
					.join("\n\n");
			}
		}
	} catch {
		// AI Search may not be indexed yet — fall back transparently to D1 FTS.
	}

	const { items } = await search(query, {
		collections: ["posts", "pages"],
		limit,
	});

	if (items.length === 0) return null;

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
	return JSON.stringify(formatted, null, 2);
}

function getTemplateVar(value: string | string[] | undefined): string | null {
	if (typeof value === "string") return value;
	if (Array.isArray(value) && typeof value[0] === "string") return value[0];
	return null;
}

function buildPublicMcpServer(origin: string, clientKey: string): McpServer {
	const server = new McpServer({
		name: "jorels-blog",
		version: "1.1.0",
	});

	// ── Tools (7 read-only) ──────────────────────────────────────────────

	server.registerTool(
		"ask_notes",
		{
			title: "Ask Jorel's Notes",
			description:
				"Answer a question strictly using Jorel's published notes with citations. Uses edge caching and Cloudflare AI Search, with automatic full-text fallback.",
			inputSchema: {
				question: z
					.string()
					.trim()
					.min(2)
					.max(300)
					.describe("Question to answer strictly from Jorel's published notes."),
			},
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ question }) => {
			const result = await askNotes(question, { origin, clientKey });
			const parts: string[] = [];

			if (result.answer) {
				parts.push(result.answer);
				if (result.cached) {
					parts.push("_Returned from edge cache._");
				}
			} else if (result.notice) {
				parts.push(result.notice);
			}

			if (result.sources.length > 0) {
				parts.push("", "## Sources", "");
				for (const src of result.sources) {
					const snippetSuffix = src.snippet ? ` — ${src.snippet}` : "";
					parts.push(
						`- [${src.title}](${origin}${src.url}) ([Markdown](${origin}${src.markdownUrl}))${snippetSuffix}`,
					);
				}
			}

			if (parts.length === 0) {
				parts.push(`No published content matched "${question}".`);
			}

			return {
				content: [{ type: "text" as const, text: parts.join("\n") }],
			};
		},
	);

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
			const text = await retrieveContextText(query, origin, limit);
			return {
				content: [
					{
						type: "text" as const,
						text: text ?? `No published content matched "${query}".`,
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
		async () => ({
			content: [
				{
					type: "text" as const,
					text: await buildFullContextMarkdown(origin),
				},
			],
		}),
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

	// ── Resources (2 static + 2 templates) ───────────────────────────────

	server.registerResource(
		"full-context",
		"blog://llms-full.txt",
		{
			title: "Complete Site Context",
			description:
				"All published pages and posts as a single Markdown document.",
			mimeType: "text/markdown",
		},
		async (uri) => ({
			contents: [
				{
					uri: uri.href,
					mimeType: "text/markdown",
					text: await buildFullContextMarkdown(origin),
				},
			],
		}),
	);

	server.registerResource(
		"site-index",
		"blog://llms.txt",
		{
			title: "Site Index",
			description:
				"Lightweight index of all published pages, posts, and open interfaces.",
			mimeType: "text/plain",
		},
		async (uri) => ({
			contents: [
				{
					uri: uri.href,
					mimeType: "text/plain",
					text: await buildSiteIndexText(origin),
				},
			],
		}),
	);

	server.registerResource(
		"post",
		new ResourceTemplate("blog://posts/{slug}", {
			list: async () => {
				const { entries: posts } = await getEmDashCollection("posts", {
					orderBy: { published_at: "desc" },
				});
				return {
					resources: posts.map((post) => ({
						uri: `blog://posts/${post.id}`,
						name: post.data.title ?? post.id,
						...(post.data.excerpt ? { description: post.data.excerpt } : {}),
						mimeType: "text/markdown",
					})),
				};
			},
		}),
		{
			title: "Published Blog Post",
			description: "Individual published post in Markdown format.",
			mimeType: "text/markdown",
		},
		async (uri, variables) => {
			const rawSlug = getTemplateVar(variables.slug);
			const decoded = rawSlug ? decodeSlug(rawSlug) : null;
			if (!decoded) {
				throw new Error("Invalid post slug.");
			}
			const { entry: post } = await getEmDashEntry("posts", decoded);
			if (!post) {
				throw new Error(`Post not found: ${decoded}`);
			}
			const tags = (post.data.terms?.tag ?? []).map((t) => ({ label: t.label }));
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "text/markdown",
						text: formatPostMarkdown(post, { origin, tags }),
					},
				],
			};
		},
	);

	server.registerResource(
		"page",
		new ResourceTemplate("blog://pages/{slug}", {
			list: async () => {
				const { entries: pages } = await getEmDashCollection("pages");
				return {
					resources: pages.map((page) => {
						const slug = page.data.slug || page.id;
						return {
							uri: `blog://pages/${slug}`,
							name: page.data.title ?? slug,
							mimeType: "text/markdown",
						};
					}),
				};
			},
		}),
		{
			title: "Published Page",
			description: "Individual published page in Markdown format.",
			mimeType: "text/markdown",
		},
		async (uri, variables) => {
			const rawSlug = getTemplateVar(variables.slug);
			const decoded = rawSlug ? decodeSlug(rawSlug) : null;
			if (!decoded) {
				throw new Error("Invalid page slug.");
			}
			const { entry: page } = await getEmDashEntry("pages", decoded);
			if (!page) {
				throw new Error(`Page not found: ${decoded}`);
			}
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "text/markdown",
						text: formatPageMarkdown(page, { origin }),
					},
				],
			};
		},
	);

	// ── Prompts (2 reusable collaborative templates) ─────────────────────

	server.registerPrompt(
		"discuss-post",
		{
			title: "Discuss a Published Post",
			description:
				"Load a published post in Markdown with Jorel's neutral, collaborative discussion framing.",
			argsSchema: {
				slug: z
					.string()
					.min(1)
					.max(200)
					.describe("Slug of the published post to discuss."),
			},
		},
		async ({ slug }) => {
			const decoded = decodeSlug(slug);
			if (!decoded) {
				throw new Error("Invalid post slug.");
			}
			const { entry: post } = await getEmDashEntry("posts", decoded);
			if (!post) {
				throw new Error(`Post not found: ${decoded}`);
			}
			const tags = (post.data.terms?.tag ?? []).map((t) => ({ label: t.label }));
			const markdown = formatPostMarkdown(post, { origin, tags });
			return {
				description: `Discuss "${post.data.title ?? post.id}"`,
				messages: [
					{
						role: "user" as const,
						content: {
							type: "text" as const,
							text: `${DISCUSS_POST_PROMPT_PREFIX}${markdown}`,
						},
					},
				],
			};
		},
	);

	server.registerPrompt(
		"synthesize-topic",
		{
			title: "Synthesize a Topic Across Notes",
			description:
				"Retrieve relevant excerpts from Jorel's published notes and ask for a grounded synthesis highlighting open questions or tensions.",
			argsSchema: {
				topic: z
					.string()
					.min(1)
					.max(200)
					.describe("Topic or question to explore across Jorel's published notes."),
			},
		},
		async ({ topic }) => {
			const context = await retrieveContextText(topic, origin, 8);
			const body = context
				? [
						`Please synthesize Jorel's perspective on "${topic}" strictly from the published note excerpts below.`,
						"Cite which note each point comes from, note any open questions or tensions across the notes, and clearly distinguish what Jorel directly states from what is outside these excerpts.",
						"",
						context,
					].join("\n")
				: `No published excerpts matched "${topic}". Let the user know and suggest browsing ${origin}/llms.txt for available topics.`;

			return {
				description: `Synthesize Jorel's notes on "${topic}"`,
				messages: [
					{
						role: "user" as const,
						content: {
							type: "text" as const,
							text: body,
						},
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
	const clientKey =
		request.headers.get("cf-connecting-ip") ??
		request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
		"anonymous";

	const server = buildPublicMcpServer(url.origin, clientKey);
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
