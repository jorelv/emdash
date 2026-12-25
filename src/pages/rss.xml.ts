import type { APIRoute } from "astro";
import { getEmDashCollection, getSiteSettingsWithCacheHint } from "emdash";

import { portableTextToHtml } from "../utils/portable-text-html";
import { resolveBlogSiteIdentity } from "../utils/site-identity";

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
	const posts = postsResult.entries;

	const items = posts
		.map((post) => {
			if (!post.data.publishedAt) return null;
			const pubDate = post.data.publishedAt.toUTCString();
			const postUrl = `${siteUrl}/posts/${post.id}`;
			const title = escapeXml(post.data.title || "Untitled");
			const description = escapeXml(post.data.excerpt || "");
			const contentHtml = portableTextToHtml(post.data.content, { origin: siteUrl });
			const safeCdata = contentHtml.replaceAll("]]>", "]]]]><![CDATA[>");

			const bylineNames = (post.data.bylines ?? [])
				.map((entry) => entry.byline?.displayName)
				.filter((name): name is string => typeof name === "string" && name.trim().length > 0);
			const creator = bylineNames[0] ?? "Jorel Van Os";

			const categories = [
				...(post.data.terms?.category ?? []).map((c) => c.label),
				...(post.data.terms?.tag ?? []).map((t) => t.label),
			]
				.filter(Boolean)
				.map((label) => `      <category>${escapeXml(label)}</category>`)
				.join("\n");

			return `    <item>
      <title>${title}</title>
      <link>${postUrl}</link>
      <guid isPermaLink="true">${postUrl}</guid>
      <pubDate>${pubDate}</pubDate>
      <dc:creator>${escapeXml(creator)}</dc:creator>
${categories ? `${categories}\n` : ""}      <description>${description}</description>
      <content:encoded><![CDATA[${safeCdata}]]></content:encoded>
    </item>`;
		})
		.filter(Boolean)
		.join("\n");

	const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${escapeXml(siteTitle)}</title>
    <description>${escapeXml(siteTagline)}</description>
    <link>${siteUrl}</link>
    <atom:link href="${siteUrl}/rss.xml" rel="self" type="application/rss+xml"/>
    <language>en-us</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>`;

	return new Response(rss, {
		headers: {
			"Content-Type": "application/rss+xml; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
			"X-Content-Type-Options": "nosniff",
		},
	});
};

const XML_ESCAPE_PATTERNS = [
	[/&/g, "&amp;"],
	[/</g, "&lt;"],
	[/>/g, "&gt;"],
	[/"/g, "&quot;"],
	[/'/g, "&apos;"],
] as const;

function escapeXml(str: string): string {
	let result = str;
	for (const [pattern, replacement] of XML_ESCAPE_PATTERNS) {
		result = result.replace(pattern, replacement);
	}
	return result;
}
