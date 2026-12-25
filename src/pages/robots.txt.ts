import type { APIRoute } from "astro";

export const prerender = false;

const ALLOWED_AI_AGENTS = [
	"Google-Extended",
	"GoogleOther",
	"GoogleAgent-URLContext",
	"Gemini-Deep-Research",
	"ChatGPT-User",
	"OAI-SearchBot",
	"Claude-User",
	"Claude-SearchBot",
	"Perplexity-User",
	"PerplexityBot",
	"Applebot-Extended",
	"DuckAssistBot",
];

const BLOCKED_SEARCH_ENGINES = [
	"Googlebot",
	"Bingbot",
	"DuckDuckBot",
	"Slurp",
	"Baiduspider",
	"YandexBot",
	"Sogou",
	"Exabot",
	"ia_archiver",
];

export const GET: APIRoute = async ({ url }) => {
	const origin = url.origin;
	const lines: string[] = [
		"# Semi-private knowledge base: excluded from public search engines,",
		"# explicitly open to user-triggered AI assistants and open readers.",
		`# Index: ${origin}/llms.txt`,
		`# Full context: ${origin}/llms-full.txt`,
		`# Public read-only MCP: ${origin}/mcp`,
		`# AI hub & Q&A: ${origin}/ai`,
		"",
		"# Allow user-triggered AI fetchers and assistants",
	];

	for (const agent of ALLOWED_AI_AGENTS) {
		lines.push(`User-agent: ${agent}`);
	}
	lines.push("Allow: /", "Disallow: /_emdash/", "Disallow: /api/ask", "");

	lines.push("# Exclude public search engine indexing");
	for (const bot of BLOCKED_SEARCH_ENGINES) {
		lines.push(`User-agent: ${bot}`);
	}
	lines.push("Disallow: /", "");

	lines.push(
		"# Default: allow RSS readers, MCP clients, and new AI tools",
		"User-agent: *",
		"Allow: /",
		"Disallow: /_emdash/",
		"Disallow: /api/ask",
		"",
	);

	return new Response(lines.join("\n"), {
		status: 200,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Content-Signal": "search=no, ai-input=yes",
		},
	});
};
