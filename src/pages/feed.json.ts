import type { APIRoute } from "astro";
import { getEmDashCollection, getSiteSettingsWithCacheHint } from "emdash";

import { formatPostMarkdown } from "../utils/markdown";
import { GENERATED_OG_SLUGS } from "../utils/og-manifest";
import { portableTextToHtml } from "../utils/portable-text-html";
import { resolveBlogSiteIdentity } from "../utils/site-identity";

export const prerender = false;

function getImageUrl(img: unknown, origin: string): string | undefined {
	if (!img || typeof img !== "object") return undefined;
	const image = img as Record<string, unknown>;
	if (typeof image.src === "string" && image.src) {
		return image.src.startsWith("http")
			? image.src
			: `${origin}${image.src}`;
	}
	const meta = image.meta as Record<string, unknown> | undefined;
	const storageKey =
		(typeof meta?.storageKey === "string" ? meta.storageKey : undefined) ||
		(typeof image.id === "string" ? image.id : undefined);
	if (storageKey) {
		return `${origin}/_emdash/api/media/file/${storageKey.split("/").map(encodeURIComponent).join("/")}`;
	}
	return undefined;
}

export const GET: APIRoute = async ({ site, url, cache }) => {
	const siteUrl = (site?.toString() || url.origin).replace(/\/$/, "");
	const [settingsResult, postsResult] = await Promise.all([
		getSiteSettingsWithCacheHint(),
		getEmDashCollection("posts", {
			orderBy: { published_at: "desc" },
			limit: 20,
		}),
	]);

	if (cache?.enabled) {
		cache.set(settingsResult.cacheHint);
		cache.set(postsResult.cacheHint);
	}

	const { siteTitle, siteTagline } = resolveBlogSiteIdentity(settingsResult.data);

	const items = postsResult.entries.map((post) => {
		const postUrl = `${siteUrl}/posts/${post.id}`;
		const tags = (post.data.terms?.tag ?? []).map((t) => ({ label: t.label }));
		const allTagLabels = [
			...(post.data.terms?.category ?? []).map((c) => c.label),
			...tags.map((t) => t.label),
		];
		const featured = getImageUrl(post.data.featured_image, siteUrl);
		const ogImage = GENERATED_OG_SLUGS.has(post.id)
			? `${siteUrl}/og/${post.id}.png`
			: `${siteUrl}/og/default.png`;

		return {
			id: postUrl,
			url: postUrl,
			title: post.data.title || "Untitled",
			...(post.data.excerpt ? { summary: post.data.excerpt } : {}),
			content_html: portableTextToHtml(post.data.content, { origin: siteUrl }),
			content_text: formatPostMarkdown(post, { origin: siteUrl, tags }),
			image: featured ?? ogImage,
			...(post.data.publishedAt
				? { date_published: post.data.publishedAt.toISOString() }
				: {}),
			date_modified: post.data.updatedAt.toISOString(),
			...(allTagLabels.length > 0 ? { tags: allTagLabels } : {}),
		};
	});

	const feed = {
		version: "https://jsonfeed.org/version/1.1",
		title: siteTitle,
		home_page_url: siteUrl,
		feed_url: `${siteUrl}/feed.json`,
		description: siteTagline,
		language: "en",
		authors: [
			{
				name: "Jorel Van Os",
				url: "https://linkedin.com/in/jorelv",
			},
		],
		items,
	};

	return new Response(JSON.stringify(feed, null, 2), {
		status: 200,
		headers: {
			"Content-Type": "application/feed+json; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
			"X-Content-Type-Options": "nosniff",
		},
	});
};
