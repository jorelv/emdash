import { portableTextToMarkdown } from "emdash/client";

type PostLike = {
	id: string;
	data: {
		title?: string | null;
		excerpt?: string | null;
		content?: unknown;
		publishedAt?: Date | null;
		updatedAt?: Date | null;
	};
};

type PageLike = {
	id: string;
	data: {
		title?: string | null;
		slug?: string | null;
		content?: unknown;
	};
};

/**
 * Normalize whitespace and remove token-wasting artifacts from Markdown output.
 */
export function cleanMarkdown(md: string): string {
	return md
		.replace(/\u200B/g, "")
		.replace(/\u00A0/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/[ \t]+$/gm, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

export function estimateMarkdownTokens(md: string): number {
	return Math.max(1, Math.ceil(md.length / 4));
}

function escapeYamlString(value: string): string {
	return JSON.stringify(value);
}

export function formatPostMarkdown(
	post: PostLike,
	options?: { origin?: string; tags?: Array<{ label: string }> },
): string {
	const title = post.data.title ?? "Untitled";
	const dateStr = post.data.publishedAt
		? post.data.publishedAt.toISOString().split("T")[0]
		: undefined;
	const canonicalUrl = options?.origin
		? `${options.origin}/posts/${post.id}`
		: `/posts/${post.id}`;
	const tags = options?.tags?.map((t) => t.label).filter(Boolean) ?? [];

	const frontmatter: string[] = [
		"---",
		`title: ${escapeYamlString(title)}`,
		`url: ${escapeYamlString(canonicalUrl)}`,
	];
	if (dateStr) {
		frontmatter.push(`date: ${dateStr}`);
	}
	if (post.data.excerpt) {
		frontmatter.push(`description: ${escapeYamlString(post.data.excerpt)}`);
	}
	if (tags.length > 0) {
		frontmatter.push(`tags: [${tags.map(escapeYamlString).join(", ")}]`);
	}
	frontmatter.push("---");

	const body = cleanMarkdown(
		portableTextToMarkdown((post.data.content ?? []) as Parameters<typeof portableTextToMarkdown>[0]),
	);

	return `${frontmatter.join("\n")}\n\n# ${title}\n\n${body}\n`;
}

export function formatPageMarkdown(
	page: PageLike,
	options?: { origin?: string },
): string {
	const title = page.data.title ?? "Untitled";
	const slug = page.data.slug || page.id;
	const canonicalUrl = options?.origin
		? `${options.origin}/pages/${slug}`
		: `/pages/${slug}`;

	const frontmatter = [
		"---",
		`title: ${escapeYamlString(title)}`,
		`url: ${escapeYamlString(canonicalUrl)}`,
		"---",
	];

	const body = cleanMarkdown(
		portableTextToMarkdown((page.data.content ?? []) as Parameters<typeof portableTextToMarkdown>[0]),
	);

	return `${frontmatter.join("\n")}\n\n# ${title}\n\n${body}\n`;
}

export function markdownResponse(
	body: string,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "text/markdown; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"x-markdown-tokens": String(estimateMarkdownTokens(body)),
			"Content-Signal": "search=yes, ai-input=yes, ai-train=yes",
			...extraHeaders,
		},
	});
}
