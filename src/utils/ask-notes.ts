import { getEmDashCollection, search } from "emdash";

export interface AskSource {
	title: string;
	url: string;
	markdownUrl: string;
	snippet?: string;
	score?: number;
}

export interface AskResult {
	mode: "ai" | "fallback";
	cached: boolean;
	answer: string | null;
	notice?: string;
	sources: AskSource[];
	rateLimited?: boolean;
	retryAfterSeconds?: number;
}

type AiSearchChunk = {
	text?: string;
	score?: number;
	item?: {
		key?: string;
		metadata?: Record<string, unknown>;
	};
};

type AiSearchChatCompletionsResponse = {
	choices?: Array<{
		message?: {
			role?: string;
			content?: string | null;
		};
	}>;
	chunks?: AiSearchChunk[];
};

type AiSearchChatCompletionsParams = {
	messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
	model?: string;
	stream?: boolean;
	max_tokens?: number;
	temperature?: number;
	ai_search_options?: {
		retrieval?: {
			max_num_results?: number;
			return_on_failure?: boolean;
		};
		query_rewrite?: { enabled?: boolean };
		reranking?: { enabled?: boolean };
		cache?: {
			enabled?: boolean;
			cache_threshold?: "super_strict_match" | "close_enough" | "flexible_friend" | "anything_goes";
		};
	};
};

type AiSearchNamespaceBinding = {
	get(name: string): {
		chatCompletions(
			params: AiSearchChatCompletionsParams,
		): Promise<AiSearchChatCompletionsResponse | ReadableStream<Uint8Array> | Response>;
	};
};

const RATE_WINDOW_MS = 600_000; // 10 minutes
const MAX_REQUESTS_PER_WINDOW = 5;
const MAX_DAILY_UNCACHED = 40;
const MAX_TRACKED_CLIENTS = 1000;
const CORPUS_VERSION_TTL_MS = 300_000; // 5 minutes
const EDGE_CACHE_MAX_AGE_SECONDS = 86_400; // 24 hours
const PRIMARY_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

const SYSTEM_PROMPT = [
	"You are answering reader questions strictly using Jorel's published notes provided in the retrieved context.",
	"Never invent facts, opinions, or recommendations not supported by the provided notes.",
	"Keep answers concise (2 to 4 short paragraphs or bullet points) in plain text or light Markdown without raw HTML.",
	"If the retrieved notes do not directly address the question, say so plainly and mention what related notes cover instead.",
].join(" ");

// Isolate-local guards keep costs at ~$0 without spending KV writes.
const clientWindows = new Map<string, number[]>();
let dailyCounter = { day: "", count: 0 };
let cachedCorpusVersion: { value: string; expiresAt: number } | null = null;

export function normalizeQuestion(raw: string): string {
	return raw
		.replace(/[\u0000-\u001F\u007F]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function decodeHtmlEntities(text: string): string {
	return text
		.replace(/&#(\d+);/g, (_, code: string) => {
			const num = Number.parseInt(code, 10);
			return Number.isFinite(num) && num >= 0 && num <= 0x10ffff
				? String.fromCodePoint(num)
				: "";
		})
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'");
}

function stripHighlightMarks(text: string): string {
	return decodeHtmlEntities(text.replace(/<\/?mark>/gi, "")).trim();
}

function toSafeRelativePath(rawUrl: unknown, origin: string): string | null {
	if (typeof rawUrl !== "string") return null;
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;

	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
		return trimmed;
	}

	try {
		const parsed = new URL(trimmed);
		if (parsed.origin === origin && parsed.pathname.startsWith("/")) {
			return `${parsed.pathname}${parsed.search}`;
		}
	} catch {
		return null;
	}
	return null;
}

function toMarkdownUrl(relativePath: string): string {
	const pathOnly = relativePath.split(/[?#]/)[0] || relativePath;
	if (pathOnly.endsWith(".md")) return pathOnly;
	const trimmed = pathOnly.length > 1 ? pathOnly.replace(/\/$/, "") : pathOnly;
	return `${trimmed}.md`;
}

function keyToRelativePath(key: string): string | null {
	const trimmed = key.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
		return trimmed;
	}
	if (/^(posts|pages)\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
		return `/${trimmed}`;
	}
	return null;
}

function getEdgeCache(): Cache | null {
	try {
		const cachesApi = (
			globalThis as unknown as { caches?: { default?: Cache } }
		).caches;
		return cachesApi?.default ?? null;
	} catch {
		return null;
	}
}

async function getCorpusVersion(): Promise<string> {
	const now = Date.now();
	if (cachedCorpusVersion && cachedCorpusVersion.expiresAt > now) {
		return cachedCorpusVersion.value;
	}

	let version = "v0";
	try {
		const { entries } = await getEmDashCollection("posts", {
			orderBy: { updated_at: "desc" },
			limit: 1,
		});
		const latest = entries[0]?.data.updatedAt;
		if (latest instanceof Date && !Number.isNaN(latest.getTime())) {
			version = latest.toISOString();
		}
	} catch {
		// Fall back cleanly if DB read fails momentarily.
	}

	cachedCorpusVersion = {
		value: version,
		expiresAt: now + CORPUS_VERSION_TTL_MS,
	};
	return version;
}

async function sha256Hex(input: string): Promise<string> {
	const data = new TextEncoder().encode(input);
	const digest = await crypto.subtle.digest("SHA-256", data);
	const bytes = new Uint8Array(digest);
	let hex = "";
	for (const byte of bytes) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
}

async function buildCacheRequest(origin: string, question: string): Promise<Request> {
	const corpusVersion = await getCorpusVersion();
	const hashHex = await sha256Hex(`${corpusVersion}:${question.toLowerCase()}`);
	return new Request(`${origin}/__ask-cache/v2/${hashHex}`, { method: "GET" });
}

async function readEdgeCache(
	edgeCache: Cache | null,
	cacheRequest: Request,
): Promise<AskResult | null> {
	if (!edgeCache) return null;
	try {
		const hit = await edgeCache.match(cacheRequest);
		if (!hit) return null;
		const cached = (await hit.json()) as AskResult;
		if (cached && typeof cached.answer === "string" && cached.answer.length > 0) {
			return { ...cached, mode: "ai", cached: true };
		}
	} catch {
		// Ignore cache read failures and proceed normally.
	}
	return null;
}

async function writeEdgeCache(
	edgeCache: Cache | null,
	cacheRequest: Request,
	result: AskResult,
): Promise<void> {
	if (!edgeCache) return;
	try {
		await edgeCache.put(
			cacheRequest,
			new Response(JSON.stringify(result), {
				headers: {
					"Content-Type": "application/json; charset=utf-8",
					"Cache-Control": `public, max-age=${EDGE_CACHE_MAX_AGE_SECONDS}`,
				},
			}),
		);
	} catch {
		// Ignore cache write failures (e.g., local dev).
	}
}

function utcDay(nowMs: number): string {
	return new Date(nowMs).toISOString().slice(0, 10);
}

function checkAndConsumeRateLimit(clientKey: string): {
	allowed: boolean;
	retryAfterSeconds?: number;
} {
	const now = Date.now();
	const today = utcDay(now);
	if (dailyCounter.day !== today) {
		dailyCounter = { day: today, count: 0 };
	}

	if (dailyCounter.count >= MAX_DAILY_UNCACHED) {
		const nextMidnight = Date.UTC(
			new Date(now).getUTCFullYear(),
			new Date(now).getUTCMonth(),
			new Date(now).getUTCDate() + 1,
		);
		return {
			allowed: false,
			retryAfterSeconds: Math.max(60, Math.ceil((nextMidnight - now) / 1000)),
		};
	}

	if (clientWindows.size >= MAX_TRACKED_CLIENTS) {
		for (const [key, timestamps] of clientWindows) {
			const fresh = timestamps.filter((ts) => now - ts < RATE_WINDOW_MS);
			if (fresh.length === 0) {
				clientWindows.delete(key);
			} else {
				clientWindows.set(key, fresh);
			}
		}
		if (clientWindows.size >= MAX_TRACKED_CLIENTS) {
			const oldestKey = clientWindows.keys().next().value;
			if (oldestKey !== undefined) clientWindows.delete(oldestKey);
		}
	}

	const key = clientKey.slice(0, 128) || "anonymous";
	const recent = (clientWindows.get(key) ?? []).filter(
		(ts) => now - ts < RATE_WINDOW_MS,
	);
	if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
		const oldest = recent[0] ?? now;
		return {
			allowed: false,
			retryAfterSeconds: Math.max(
				1,
				Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000),
			),
		};
	}

	recent.push(now);
	clientWindows.set(key, recent);
	dailyCounter.count += 1;
	return { allowed: true };
}

function extractSourcesFromChunks(
	chunks: AiSearchChunk[],
	origin: string,
): AskSource[] {
	const seen = new Set<string>();
	const sources: AskSource[] = [];

	for (const chunk of chunks) {
		const meta = chunk.item?.metadata ?? {};
		const rawUrl = meta.url ?? (chunk.item?.key ? keyToRelativePath(chunk.item.key) : null);
		const url = toSafeRelativePath(rawUrl, origin);
		if (!url || seen.has(url)) continue;
		seen.add(url);

		const rawTitle = typeof meta.title === "string" ? meta.title : "";
		const title =
			decodeHtmlEntities(rawTitle).trim() ||
			url.split("/").filter(Boolean).pop() ||
			url;

		const rawSnippet =
			typeof meta.excerpt === "string" && meta.excerpt.trim()
				? meta.excerpt
				: typeof meta.description === "string" && meta.description.trim()
					? meta.description
					: typeof chunk.text === "string"
						? chunk.text.slice(0, 220)
						: "";
		const snippet = rawSnippet ? stripHighlightMarks(rawSnippet) : undefined;
		const score =
			typeof chunk.score === "number" && Number.isFinite(chunk.score)
				? Number(chunk.score.toFixed(3))
				: undefined;

		sources.push({
			title,
			url,
			markdownUrl: toMarkdownUrl(url),
			...(snippet ? { snippet } : {}),
			...(score !== undefined ? { score } : {}),
		});

		if (sources.length >= 5) break;
	}

	return sources;
}

const STOP_WORDS = new Set([
	"a", "an", "and", "are", "about", "as", "at", "be", "by", "can", "do",
	"does", "for", "from", "happened", "have", "how", "in", "is", "it",
	"jorel", "jorels", "notes", "of", "on", "or", "say", "says", "that",
	"the", "their", "this", "to", "was", "what", "whats", "when", "where",
	"which", "who", "why", "with", "wrong", "your",
]);

function extractSearchKeywords(question: string): string {
	const tokens = question
		.toLowerCase()
		.replace(/['’]s\b/g, "")
		.replace(/[^a-z0-9\s-]/g, " ")
		.split(/\s+/)
		.filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
	return tokens.slice(0, 6).join(" ");
}

async function fallbackSearch(question: string): Promise<AskSource[]> {
	const mapItems = (items: Awaited<ReturnType<typeof search>>["items"]): AskSource[] =>
		items.map((item) => {
			const slug = item.slug ?? item.id;
			const prefix = item.collection === "pages" ? "pages" : "posts";
			const url = `/${prefix}/${slug}`;
			const snippet = item.snippet ? stripHighlightMarks(item.snippet) : undefined;
			return {
				title: item.title ?? slug,
				url,
				markdownUrl: toMarkdownUrl(url),
				...(snippet ? { snippet } : {}),
			};
		});

	try {
		const primary = await search(question, {
			collections: ["posts", "pages"],
			limit: 5,
		});
		if (primary.items.length > 0) return mapItems(primary.items);

		const keywords = extractSearchKeywords(question);
		if (keywords && keywords !== question.toLowerCase()) {
			const retry = await search(keywords, {
				collections: ["posts", "pages"],
				limit: 5,
			});
			if (retry.items.length > 0) return mapItems(retry.items);

			// Final fallback: search by the longest single keyword token (e.g. "entra").
			const longest = keywords
				.split(" ")
				.sort((a, b) => b.length - a.length)[0];
			if (longest && longest !== keywords) {
				const single = await search(longest, {
					collections: ["posts", "pages"],
					limit: 5,
				});
				return mapItems(single.items);
			}
		}
		return [];
	} catch {
		return [];
	}
}

async function getAiSearchInstance() {
	// @ts-expect-error cloudflare:workers is provided by the Workers runtime
	const cfWorkers = await import("cloudflare:workers").catch(() => null);
	const aiSearch = (
		cfWorkers?.env as { AI_SEARCH?: AiSearchNamespaceBinding } | undefined
	)?.AI_SEARCH;
	if (!aiSearch) {
		throw new Error("AI_SEARCH binding unavailable");
	}
	return aiSearch.get("emdash");
}

function buildBaseParams(question: string, stream: boolean): AiSearchChatCompletionsParams {
	return {
		messages: [
			{ role: "system", content: SYSTEM_PROMPT },
			{ role: "user", content: question },
		],
		stream,
		max_tokens: 450,
		temperature: 0.2,
		ai_search_options: {
			retrieval: {
				max_num_results: 5,
				return_on_failure: false,
			},
			query_rewrite: { enabled: false },
			reranking: { enabled: false },
			cache: { enabled: true, cache_threshold: "close_enough" },
		},
	};
}

async function invokeChatCompletions(
	instance: ReturnType<AiSearchNamespaceBinding["get"]>,
	baseParams: AiSearchChatCompletionsParams,
) {
	try {
		return await instance.chatCompletions({
			...baseParams,
			model: PRIMARY_MODEL,
		});
	} catch (firstErr) {
		const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
		if (/model|invalid|unsupported|parameter/i.test(msg)) {
			return await instance.chatCompletions(baseParams);
		}
		throw firstErr;
	}
}

const RATE_LIMIT_NOTICE =
	"AI synthesis is temporarily rate-limited to keep this site free. Here are the closest matching notes directly from the library, or grab /llms-full.txt for your own AI.";

const UNAVAILABLE_NOTICE =
	"AI synthesis is unavailable right now — showing direct full-text matches instead. You can also copy /llms-full.txt or connect /mcp to your own AI.";

export async function askNotes(
	rawQuestion: string,
	options: { origin: string; clientKey: string },
): Promise<AskResult> {
	const question = normalizeQuestion(rawQuestion);
	if (!question) {
		return {
			mode: "fallback",
			cached: false,
			answer: null,
			notice: "Enter a question to search the published notes.",
			sources: [],
		};
	}

	const edgeCache = getEdgeCache();
	const cacheRequest = await buildCacheRequest(options.origin, question);

	const cached = await readEdgeCache(edgeCache, cacheRequest);
	if (cached) return cached;

	const limit = checkAndConsumeRateLimit(options.clientKey);
	if (!limit.allowed) {
		const sources = await fallbackSearch(question);
		return {
			mode: "fallback",
			cached: false,
			rateLimited: true,
			retryAfterSeconds: limit.retryAfterSeconds,
			answer: null,
			notice: RATE_LIMIT_NOTICE,
			sources,
		};
	}

	try {
		const instance = await getAiSearchInstance();
		const response = (await invokeChatCompletions(
			instance,
			buildBaseParams(question, false),
		)) as AiSearchChatCompletionsResponse;

		const answer = response?.choices?.[0]?.message?.content?.trim() || null;
		const sources = extractSourcesFromChunks(
			response?.chunks ?? [],
			options.origin,
		);

		if (answer) {
			const result: AskResult = { mode: "ai", cached: false, answer, sources };
			await writeEdgeCache(edgeCache, cacheRequest, result);
			return result;
		}
	} catch (error) {
		console.error("[ask-notes] AI Search chatCompletions fallback:", error);
	}

	const sources = await fallbackSearch(question);
	return {
		mode: "fallback",
		cached: false,
		answer: null,
		notice: UNAVAILABLE_NOTICE,
		sources,
	};
}

function formatSseEvent(event: string, data: unknown): Uint8Array {
	return new TextEncoder().encode(
		`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
	);
}

export async function askNotesStream(
	rawQuestion: string,
	options: { origin: string; clientKey: string },
): Promise<{
	stream: ReadableStream<Uint8Array>;
	rateLimited?: boolean;
	retryAfterSeconds?: number;
}> {
	const question = normalizeQuestion(rawQuestion);
	if (!question) {
		return {
			stream: new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(formatSseEvent("meta", { mode: "fallback", cached: false }));
					controller.enqueue(
						formatSseEvent("notice", {
							notice: "Enter a question to search the published notes.",
						}),
					);
					controller.enqueue(formatSseEvent("sources", { sources: [] }));
					controller.enqueue(formatSseEvent("done", {}));
					controller.close();
				},
			}),
		};
	}

	const edgeCache = getEdgeCache();
	const cacheRequest = await buildCacheRequest(options.origin, question);
	const cached = await readEdgeCache(edgeCache, cacheRequest);
	if (cached) {
		return {
			stream: new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(formatSseEvent("meta", { mode: "ai", cached: true }));
					if (cached.answer) {
						controller.enqueue(formatSseEvent("delta", { text: cached.answer }));
					}
					controller.enqueue(formatSseEvent("sources", { sources: cached.sources }));
					controller.enqueue(formatSseEvent("done", {}));
					controller.close();
				},
			}),
		};
	}

	const limit = checkAndConsumeRateLimit(options.clientKey);
	if (!limit.allowed) {
		const sources = await fallbackSearch(question);
		return {
			rateLimited: true,
			retryAfterSeconds: limit.retryAfterSeconds,
			stream: new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(
						formatSseEvent("meta", {
							mode: "fallback",
							cached: false,
							rateLimited: true,
						}),
					);
					controller.enqueue(formatSseEvent("notice", { notice: RATE_LIMIT_NOTICE }));
					controller.enqueue(formatSseEvent("sources", { sources }));
					controller.enqueue(formatSseEvent("done", {}));
					controller.close();
				},
			}),
		};
	}

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			try {
				const instance = await getAiSearchInstance();
				const rawResult = await invokeChatCompletions(
					instance,
					buildBaseParams(question, true),
				);

				// Handle unexpected non-stream JSON response cleanly.
				const upstreamStream =
					rawResult instanceof ReadableStream
						? rawResult
						: rawResult instanceof Response
							? rawResult.body
							: null;

				if (!upstreamStream) {
					const obj = rawResult as AiSearchChatCompletionsResponse | null;
					const answer = obj?.choices?.[0]?.message?.content?.trim() || "";
					const sources = extractSourcesFromChunks(
						obj?.chunks ?? [],
						options.origin,
					);
					if (answer) {
						controller.enqueue(formatSseEvent("meta", { mode: "ai", cached: false }));
						controller.enqueue(formatSseEvent("delta", { text: answer }));
						const finalSources =
							sources.length > 0 ? sources : await fallbackSearch(question);
						await writeEdgeCache(edgeCache, cacheRequest, {
							mode: "ai",
							cached: false,
							answer,
							sources: finalSources,
						});
						controller.enqueue(formatSseEvent("sources", { sources: finalSources }));
						controller.enqueue(formatSseEvent("done", {}));
						controller.close();
						return;
					}
					throw new Error("Empty non-stream AI Search response");
				}

				controller.enqueue(formatSseEvent("meta", { mode: "ai", cached: false }));

				const reader = upstreamStream.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				let fullAnswer = "";
				let capturedChunks: AiSearchChunk[] = [];

				const processLine = (rawLine: string) => {
					const line = rawLine.trim();
					if (!line.startsWith("data:")) return;
					const payload = line.slice(5).trim();
					if (!payload || payload === "[DONE]") return;
					try {
						const parsed = JSON.parse(payload) as {
							choices?: Array<{
								delta?: { content?: string | number | null };
								message?: { content?: string | number | null };
							}>;
							chunks?: AiSearchChunk[];
						};
						if (Array.isArray(parsed.chunks) && parsed.chunks.length > 0) {
							capturedChunks = parsed.chunks;
						}
						const rawPiece =
							parsed.choices?.[0]?.delta?.content ??
							parsed.choices?.[0]?.message?.content;
						const piece =
							typeof rawPiece === "string"
								? rawPiece
								: typeof rawPiece === "number"
									? String(rawPiece)
									: "";
						if (piece.length > 0) {
							fullAnswer += piece;
							controller.enqueue(formatSseEvent("delta", { text: piece }));
						}
					} catch {
						// Ignore malformed/partial keepalive lines.
					}
				};

				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					const lines = buffer.split(/\r?\n/);
					buffer = lines.pop() ?? "";
					for (const line of lines) {
						processLine(line);
					}
				}
				buffer += decoder.decode();
				if (buffer.trim()) {
					processLine(buffer);
				}

				const trimmedAnswer = fullAnswer.trim();
				if (!trimmedAnswer) {
					throw new Error("Empty streamed answer");
				}

				const extractedSources = extractSourcesFromChunks(
					capturedChunks,
					options.origin,
				);
				const finalSources =
					extractedSources.length > 0
						? extractedSources
						: await fallbackSearch(question);

				await writeEdgeCache(edgeCache, cacheRequest, {
					mode: "ai",
					cached: false,
					answer: trimmedAnswer,
					sources: finalSources,
				});

				controller.enqueue(formatSseEvent("sources", { sources: finalSources }));
				controller.enqueue(formatSseEvent("done", {}));
				controller.close();
			} catch (error) {
				console.error("[ask-notes] streaming fallback:", error);
				const sources = await fallbackSearch(question);
				controller.enqueue(formatSseEvent("meta", { mode: "fallback", cached: false }));
				controller.enqueue(formatSseEvent("notice", { notice: UNAVAILABLE_NOTICE }));
				controller.enqueue(formatSseEvent("sources", { sources }));
				controller.enqueue(formatSseEvent("done", {}));
				controller.close();
			}
		},
	});

	return { stream };
}
