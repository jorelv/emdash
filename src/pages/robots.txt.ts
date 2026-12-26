import type { APIRoute } from "astro";

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
	const origin = url.origin;
	const body = `# Open access for humans, search engines, and AI agents.
# Index: ${origin}/llms.txt
# Full context: ${origin}/llms-full.txt
# Search for Agents: ${origin}/.well-known/search?q={query}
# Public read-only MCP: ${origin}/mcp
# AI hub & Q&A: ${origin}/ai

User-agent: *
Allow: /
Disallow: /_emdash/
Disallow: /api/ask

Sitemap: ${origin}/sitemap.xml
`;

	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Content-Signal": "search=yes, ai-input=yes, ai-train=yes",
		},
	});
};
