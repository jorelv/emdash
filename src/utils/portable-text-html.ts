type PortableTextMarkDef = {
	_key?: string;
	_type?: string;
	href?: string;
};

type PortableTextSpan = {
	_type?: string;
	text?: string;
	marks?: string[];
};

type PortableTextNode = {
	_type?: string;
	style?: string;
	listItem?: "bullet" | "number" | string;
	children?: PortableTextSpan[];
	markDefs?: PortableTextMarkDef[];
	code?: string;
	language?: string;
	src?: string;
	alt?: string;
	caption?: string;
	id?: string;
	meta?: { storageKey?: string };
};

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function sanitizeHref(rawHref: unknown, origin: string): string | null {
	if (typeof rawHref !== "string") return null;
	const trimmed = rawHref.trim();
	if (!trimmed) return null;

	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
		return `${origin}${trimmed}`;
	}

	try {
		const parsed = new URL(trimmed);
		if (
			parsed.protocol === "http:" ||
			parsed.protocol === "https:" ||
			parsed.protocol === "mailto:"
		) {
			return parsed.href;
		}
	} catch {
		return null;
	}
	return null;
}

function resolveImageUrl(block: PortableTextNode, origin: string): string | null {
	if (typeof block.src === "string" && block.src.trim()) {
		return sanitizeHref(block.src, origin);
	}
	const storageKey =
		(typeof block.meta?.storageKey === "string" && block.meta.storageKey) ||
		(typeof block.id === "string" && block.id) ||
		"";
	if (storageKey) {
		const encoded = storageKey.split("/").map(encodeURIComponent).join("/");
		return `${origin}/_emdash/api/media/file/${encoded}`;
	}
	return null;
}

function renderInlineSpans(
	children: PortableTextSpan[] | undefined,
	markDefs: PortableTextMarkDef[] | undefined,
	origin: string,
): string {
	if (!Array.isArray(children) || children.length === 0) return "";
	const defsByKey = new Map<string, PortableTextMarkDef>();
	for (const def of markDefs ?? []) {
		if (typeof def._key === "string") {
			defsByKey.set(def._key, def);
		}
	}

	let html = "";
	for (const child of children) {
		if (!child || typeof child.text !== "string") continue;
		let segment = escapeHtml(child.text);
		const marks = Array.isArray(child.marks) ? child.marks : [];

		for (const mark of marks) {
			if (mark === "code") {
				segment = `<code>${segment}</code>`;
			} else if (mark === "strong") {
				segment = `<strong>${segment}</strong>`;
			} else if (mark === "em") {
				segment = `<em>${segment}</em>`;
			} else if (mark === "underline") {
				segment = `<u>${segment}</u>`;
			} else if (mark === "strike-through") {
				segment = `<s>${segment}</s>`;
			} else {
				const def = defsByKey.get(mark);
				if (def?._type === "link") {
					const href = sanitizeHref(def.href, origin);
					if (href) {
						segment = `<a href="${escapeHtml(href)}">${segment}</a>`;
					}
				}
			}
		}

		html += segment;
	}
	return html;
}

export function portableTextToHtml(
	value: unknown,
	options: { origin: string },
): string {
	if (!Array.isArray(value)) return "";
	const { origin } = options;
	const parts: string[] = [];
	let openList: "ul" | "ol" | null = null;

	const closeList = () => {
		if (openList) {
			parts.push(`</${openList}>`);
			openList = null;
		}
	};

	for (const raw of value) {
		if (!raw || typeof raw !== "object") continue;
		const block = raw as PortableTextNode;

		if (block._type === "block") {
			const inner = renderInlineSpans(block.children, block.markDefs, origin);
			if (block.listItem === "bullet" || block.listItem === "number") {
				const tag = block.listItem === "number" ? "ol" : "ul";
				if (openList !== tag) {
					closeList();
					parts.push(`<${tag}>`);
					openList = tag;
				}
				parts.push(`<li>${inner}</li>`);
				continue;
			}

			closeList();
			switch (block.style) {
				case "h1":
					parts.push(`<h1>${inner}</h1>`);
					break;
				case "h2":
					parts.push(`<h2>${inner}</h2>`);
					break;
				case "h3":
					parts.push(`<h3>${inner}</h3>`);
					break;
				case "h4":
					parts.push(`<h4>${inner}</h4>`);
					break;
				case "blockquote":
					parts.push(`<blockquote>${inner}</blockquote>`);
					break;
				default:
					if (inner.trim().length > 0) {
						parts.push(`<p>${inner}</p>`);
					}
					break;
			}
			continue;
		}

		closeList();

		if (block._type === "code" && typeof block.code === "string") {
			const langClass =
				typeof block.language === "string" && /^[a-zA-Z0-9_+-]+$/.test(block.language)
					? ` class="language-${escapeHtml(block.language)}"`
					: "";
			parts.push(`<pre><code${langClass}>${escapeHtml(block.code)}</code></pre>`);
			continue;
		}

		if (block._type === "image") {
			const src = resolveImageUrl(block, origin);
			if (src) {
				const alt = typeof block.alt === "string" ? escapeHtml(block.alt) : "";
				const caption =
					typeof block.caption === "string" && block.caption.trim()
						? `<figcaption>${escapeHtml(block.caption.trim())}</figcaption>`
						: "";
				parts.push(
					`<figure><img src="${escapeHtml(src)}" alt="${alt}" />${caption}</figure>`,
				);
			}
		}
	}

	closeList();
	return parts.join("\n");
}
