import cloudflare from "@astrojs/cloudflare";
import { cacheCloudflare } from "@astrojs/cloudflare/cache";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
// To enable Cloudflare Email Sending once a custom domain is onboarded on this
// Cloudflare account (Cloudflare dashboard → Email Service), uncomment this
// import and add `cloudflareEmail(...)` to `plugins` below:
// import { cloudflareEmail } from "@emdash-cms/cloudflare/plugins";
import { aiSearch } from "@emdash-cms/plugin-ai-search";
import { formsPlugin } from "@emdash-cms/plugin-forms";
import { defineConfig, fontProviders } from "astro/config";
import emdash from "emdash/astro";
import { Features } from "lightningcss";

export default defineConfig({
	output: "server",
	adapter: cloudflare(),
	cache: {
		provider: cacheCloudflare(),
	},
	routeRules: {
		"/": { maxAge: 300, swr: 86400, tags: ["posts", "pages"] },
		"/ai": { maxAge: 300, swr: 86400, tags: ["posts", "pages"] },
		"/posts": { maxAge: 300, swr: 86400, tags: ["posts"] },
		"/posts/[slug]": { maxAge: 300, swr: 86400, tags: ["posts"] },
		"/posts/[slug].md": { maxAge: 300, swr: 86400, tags: ["posts"] },
		"/pages/[slug]": { maxAge: 300, swr: 86400, tags: ["pages"] },
		"/pages/[slug].md": { maxAge: 300, swr: 86400, tags: ["pages"] },
		"/category/[slug]": { maxAge: 300, swr: 86400, tags: ["posts"] },
		"/tag/[slug]": { maxAge: 300, swr: 86400, tags: ["posts"] },
		"/rss.xml": { maxAge: 3600, swr: 86400, tags: ["posts"] },
		"/feed.json": { maxAge: 3600, swr: 86400, tags: ["posts"] },
		"/llms.txt": { maxAge: 300, swr: 86400, tags: ["posts", "pages"] },
		"/llms-full.txt": { maxAge: 300, swr: 86400, tags: ["posts", "pages"] },
		"/robots.txt": { maxAge: 3600, swr: 86400 },
		"/.well-known/security.txt": { maxAge: 86400, swr: 86400 },
	},
	image: {
		layout: "constrained",
		responsiveStyles: true,
	},
	vite: {
		css: {
			// Keep light-dark() native so the footer theme switcher works in production.
			lightningcss: { exclude: Features.LightDark },
		},
	},
	integrations: [
		react(),
		emdash({
			database: d1({ binding: "DB", session: "auto", coalesce: true }),
			storage: r2({ binding: "MEDIA" }),
			toolbar: "client",
			coEditing: true,
			admin: { hiddenNavItems: ["comments"] },
			plugins: [
				formsPlugin(),
				aiSearch(),
				// cloudflareEmail({
				// 	from: { email: "cms@yourdomain.com", name: "Jorel's Blog" },
				// 	replyTo: "you@yourdomain.com",
				// }),
			],
		}),
	],
	fonts: [
		{
			provider: fontProviders.google(),
			name: "Inter",
			cssVariable: "--font-body",
			weights: [400, 500, 600, 700],
			fallbacks: ["sans-serif"],
		},
		{
			provider: fontProviders.google(),
			name: "JetBrains Mono",
			cssVariable: "--font-mono",
			weights: [400, 500],
			fallbacks: ["monospace"],
		},
	],
	devToolbar: { enabled: false },
});
