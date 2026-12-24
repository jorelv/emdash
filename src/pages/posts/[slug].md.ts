import type { APIRoute } from "astro";
import { decodeSlug, getEmDashEntry } from "emdash";
import { formatPostMarkdown, markdownResponse } from "../../utils/markdown";

export const prerender = false;

export const GET: APIRoute = async ({ params, cache, url }) => {
	const slug = decodeSlug(params.slug);
	if (!slug) {
		return new Response("Not found", { status: 404 });
	}

	const { entry: post, cacheHint } = await getEmDashEntry("posts", slug);
	if (!post) {
		return new Response("Not found", { status: 404 });
	}

	if (cache?.enabled) cache.set(cacheHint);

	const tags = (post.data.terms?.tag ?? []).map((t) => ({ label: t.label }));
	return markdownResponse(formatPostMarkdown(post, { origin: url.origin, tags }));
};
