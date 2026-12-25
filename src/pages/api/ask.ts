import type { APIRoute } from "astro";
import { z } from "zod";
import { askNotes, askNotesStream } from "../../utils/ask-notes";

export const prerender = false;

const MAX_BODY_BYTES = 2048;

const askSchema = z.object({
	question: z.string().trim().min(2).max(300),
	stream: z.boolean().optional(),
});

function jsonResponse(
	status: number,
	body: unknown,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			...extraHeaders,
		},
	});
}

function methodNotAllowed(): Response {
	return jsonResponse(
		405,
		{ error: "Method not allowed. Use POST." },
		{ Allow: "POST" },
	);
}

export const GET: APIRoute = async () => methodNotAllowed();
export const PUT: APIRoute = async () => methodNotAllowed();
export const DELETE: APIRoute = async () => methodNotAllowed();
export const PATCH: APIRoute = async () => methodNotAllowed();

export const POST: APIRoute = async ({ request, url }) => {
	const originHeader = request.headers.get("origin");
	if (originHeader && originHeader !== url.origin) {
		return jsonResponse(403, { error: "Cross-origin requests are not allowed." });
	}

	const contentType = request.headers.get("content-type") ?? "";
	if (!contentType.toLowerCase().includes("application/json")) {
		return jsonResponse(415, { error: "Content-Type must be application/json." });
	}

	const contentLength = request.headers.get("content-length");
	if (contentLength) {
		const len = Number.parseInt(contentLength, 10);
		if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
			return jsonResponse(413, { error: "Request body is too large." });
		}
	}

	let rawText: string;
	try {
		const buf = await request.arrayBuffer();
		if (buf.byteLength > MAX_BODY_BYTES) {
			return jsonResponse(413, { error: "Request body is too large." });
		}
		rawText = new TextDecoder().decode(buf);
	} catch {
		return jsonResponse(400, { error: "Unable to read request body." });
	}

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawText);
	} catch {
		return jsonResponse(400, { error: "Invalid JSON payload." });
	}

	const parsed = askSchema.safeParse(parsedJson);
	if (!parsed.success) {
		return jsonResponse(400, {
			error: "Enter a question between 2 and 300 characters.",
		});
	}

	const clientKey =
		request.headers.get("cf-connecting-ip") ??
		request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
		"anonymous";

	const wantsStream =
		parsed.data.stream === true ||
		(request.headers.get("accept") ?? "").includes("text/event-stream");

	if (wantsStream) {
		const { stream, rateLimited, retryAfterSeconds } = await askNotesStream(
			parsed.data.question,
			{ origin: url.origin, clientKey },
		);
		const headers: Record<string, string> = {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		};
		if (rateLimited && retryAfterSeconds) {
			headers["Retry-After"] = String(retryAfterSeconds);
		}
		return new Response(stream, {
			status: rateLimited ? 429 : 200,
			headers,
		});
	}

	const result = await askNotes(parsed.data.question, {
		origin: url.origin,
		clientKey,
	});

	const headers: Record<string, string> = {};
	if (result.rateLimited && result.retryAfterSeconds) {
		headers["Retry-After"] = String(result.retryAfterSeconds);
	}

	return jsonResponse(result.rateLimited ? 429 : 200, result, headers);
};
