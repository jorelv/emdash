import type { APIRoute } from "astro";

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
	const origin = url.origin;
	const body = `Contact: mailto:jorelv@gmail.com
Contact: https://linkedin.com/in/jorelv
Expires: 2027-12-25T00:00:00.000Z
Preferred-Languages: en
Canonical: ${origin}/.well-known/security.txt
Policy: ${origin}/pages/about
`;

	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
		},
	});
};
