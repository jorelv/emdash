import type { APIRoute } from "astro";
import { getEmDashCollection, getSiteSettingsWithCacheHint } from "emdash";
import { resolveBlogSiteIdentity } from "../utils/site-identity";
import { estimateMarkdownTokens } from "../utils/markdown";

export const prerender = false;

export const GET: APIRoute = async ({ cache, url }) => {
	const [settingsResult, postsResult, pagesResult] = await Promise.all([
		getSiteSettingsWithCacheHint(),
		getEmDashCollection("posts", { orderBy: { published_at: "desc" } }),
		getEmDashCollection("pages"),
	]);

	if (cache?.enabled) {
		cache.set(settingsResult.cacheHint);
		cache.set(postsResult.cacheHint);
		cache.set(pagesResult.cacheHint);
	}

	const { siteTitle, siteTagline } = resolveBlogSiteIdentity(settingsResult.data);
	const origin = url.origin;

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

	const body = `${lines.join("\n")}\n`;

	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"x-markdown-tokens": String(estimateMarkdownTokens(body)),
		},
	});
};
