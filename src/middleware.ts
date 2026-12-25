import { defineMiddleware } from "astro:middleware";

const PUBLIC_CSP = [
	"default-src 'self'",
	"base-uri 'self'",
	"object-src 'none'",
	"frame-ancestors 'self'",
	"form-action 'self'",
	"connect-src 'self'",
	"img-src 'self' data: blob:",
	"font-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"script-src 'self' 'unsafe-inline'",
	"upgrade-insecure-requests",
].join("; ");

export const onRequest = defineMiddleware(async (context, next) => {
	const response = await next();
	const headers = new Headers(response.headers);
	const { pathname, protocol } = context.url;

	if (protocol === "https:") {
		headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
	}

	if (!headers.has("X-Content-Type-Options")) {
		headers.set("X-Content-Type-Options", "nosniff");
	}
	if (!headers.has("Referrer-Policy")) {
		headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
	}
	if (!headers.has("Permissions-Policy")) {
		headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
	}

	if (!pathname.startsWith("/_emdash/")) {
		if (!headers.has("Content-Security-Policy")) {
			headers.set("Content-Security-Policy", PUBLIC_CSP);
		}
		if (!headers.has("Content-Signal")) {
			headers.set("Content-Signal", "search=no, ai-input=yes");
		}
		// Targeted search-engine exclusion without sending a blanket noindex to AI URL fetchers.
		headers.append("X-Robots-Tag", "googlebot: noindex, nofollow, noarchive");
		headers.append("X-Robots-Tag", "bingbot: noindex, nofollow, noarchive");
		headers.append("X-Robots-Tag", "duckduckbot: noindex, nofollow, noarchive");
	}

	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
});
