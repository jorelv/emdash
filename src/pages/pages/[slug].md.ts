import type { APIRoute } from "astro";
import { decodeSlug, getEmDashEntry } from "emdash";
import { formatPageMarkdown, markdownResponse } from "../../utils/markdown";

export const prerender = false;

export const GET: APIRoute = async ({ params, cache, url }) => {
	const slug = decodeSlug(params.slug);
	if (!slug) {
		return new Response("Not found", { status: 404 });
	}

	const { entry: page, cacheHint } = await getEmDashEntry("pages", slug);
	if (!page) {
		return new Response("Not found", { status: 404 });
	}

	if (cache?.enabled) cache.set(cacheHint);

	return markdownResponse(formatPageMarkdown(page, { origin: url.origin }));
};
