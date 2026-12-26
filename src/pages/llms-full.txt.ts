import type { APIRoute } from "astro";
import { getEmDashCollection, getSiteSettingsWithCacheHint } from "emdash";
import { resolveBlogSiteIdentity } from "../utils/site-identity";
import {
	estimateMarkdownTokens,
	formatPageMarkdown,
	formatPostMarkdown,
} from "../utils/markdown";

export const prerender = false;

export const GET: APIRoute = async ({ cache, url }) => {
	try {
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

		sections.push("", "---", "# END OF DOCUMENT", "");
		const output = sections.join("\n");

		return new Response(output, {
			status: 200,
			headers: {
				"Content-Type": "text/plain; charset=utf-8",
				"X-Content-Type-Options": "nosniff",
				"x-markdown-tokens": String(estimateMarkdownTokens(output)),
				"Content-Signal": "search=yes, ai-input=yes, ai-train=yes",
			},
		});
	} catch (error) {
		console.error("[llms-full.txt Error]", error);
		return new Response("Internal Server Error", { status: 500 });
	}
};
