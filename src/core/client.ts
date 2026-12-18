import { requestBuffer as defaultRequestBuffer } from './http.ts';
import type {
    CdnConfig,
    FavoriteGalleryItem,
    FavoritesPage,
    GalleryTitle,
    GetFavoritesOptions,
    HttpResponse,
    IterateFavoritesOptions,
    NHentaiClientOptions,
    NormalizedGallery,
    NormalizedImage,
    RequestBufferFn,
} from './types.ts';
import { ApiError, NotFoundError, UnauthorizedError } from './types.ts';

export const DEFAULT_BASE_URL = 'https://nhentai.net';
export const DEFAULT_USER_AGENT = 'nh-dl/0.1.0 (+https://nhentai.net)';

export interface GetGalleryOptions {
    include?: string[];
    signal?: AbortSignal;
}

function normalizeBaseUrl(baseUrl?: string): string {
    const raw = (baseUrl ?? DEFAULT_BASE_URL).trim();
    return raw.replace(/\/+$/, '');
}

function createAbortError(): Error {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    return err;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        return Promise.reject(createAbortError());
    }

    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);

        const onAbort = () => {
            clearTimeout(timer);
            reject(createAbortError());
        };

        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
    return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeImage(raw: unknown, fallbackNumber?: number): NormalizedImage {
    const record = isRecord(raw) ? raw : {};
    const path = asString(record.path);
    const width = asNumber(record.width);
    const height = asNumber(record.height);
    const number =
        typeof record.number === 'number' && Number.isFinite(record.number)
            ? record.number
            : fallbackNumber;

    return {
        path,
        w: width,
        h: height,
        ...(number !== undefined ? { number } : {}),
    };
}

export function normalizeGalleryPayload(raw: Record<string, unknown>): NormalizedGallery {
    const id = asNumber(raw.id);
    const mediaId = asString(raw.media_id ?? raw.mediaId);

    if (!id || !mediaId) {
        throw new ApiError(500, 'Gallery payload missing required id or media_id');
    }

    const rawTitle = isRecord(raw.title) ? raw.title : {};
    const title: GalleryTitle = {
        english: asString(rawTitle.english),
        japanese: typeof rawTitle.japanese === 'string' ? rawTitle.japanese : null,
        pretty: asString(rawTitle.pretty),
    };

    const rawPages = Array.isArray(raw.pages) ? raw.pages : [];
    const pages = rawPages.map((page, idx) => normalizeImage(page, idx + 1));

    const numPages =
        typeof raw.num_pages === 'number' && Number.isFinite(raw.num_pages)
            ? raw.num_pages
            : pages.length;

    const coverSource = raw.cover ?? raw.thumbnail ?? rawPages[0];
    const cover = normalizeImage(coverSource);

    const tags = Array.isArray(raw.tags) ? raw.tags : [];

    return {
        id,
        mediaId,
        title,
        tags,
        numPages,
        cover,
        pages,
    };
}

function extractErrorMessage(body: Buffer, status: number): string {
    const text = body.toString('utf8').trim();
    if (!text) return `HTTP ${status}`;

    try {
        const parsed = JSON.parse(text) as unknown;
        if (isRecord(parsed)) {
            if (typeof parsed.error === 'string' && parsed.error.trim()) {
                return parsed.error.trim();
            }
            if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
                return parsed.detail.trim();
            }
        }
    } catch {
        // Non-JSON error body; fall back to truncated text.
    }

    return text.slice(0, 200);
}

export class NHentaiClient {
    private readonly baseUrl: string;
    private readonly apiKey?: string;
    private readonly token?: string;
    private readonly requestBuffer: RequestBufferFn;
    private readonly maxRetries: number;
    private readonly retryBaseDelayMs: number;
    private readonly retryMaxDelayMs: number;
    private readonly userAgent: string;

    constructor(options: NHentaiClientOptions = {}) {
        this.baseUrl = normalizeBaseUrl(options.baseUrl);
        this.apiKey = options.apiKey?.trim() || undefined;
        this.token = options.token?.trim() || undefined;
        this.requestBuffer = options.requestBuffer ?? defaultRequestBuffer;
        this.maxRetries = Math.max(0, options.maxRetries ?? 3);
        this.retryBaseDelayMs = Math.max(50, options.retryBaseDelayMs ?? 400);
        this.retryMaxDelayMs = Math.max(this.retryBaseDelayMs, options.retryMaxDelayMs ?? 5000);
        this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    }

    private buildHeaders(): Record<string, string> {
        const headers: Record<string, string> = {
            Accept: 'application/json',
            'User-Agent': this.userAgent,
        };

        if (this.apiKey) {
            headers.Authorization = `Key ${this.apiKey}`;
        } else if (this.token) {
            headers.Authorization = `User ${this.token}`;
        }

        return headers;
    }

    private buildUrl(path: string, query?: Record<string, string | undefined>): string {
        const url = new URL(`${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`);
        if (query) {
            for (const [key, value] of Object.entries(query)) {
                if (value !== undefined && value !== '') {
                    url.searchParams.set(key, value);
                }
            }
        }
        return url.toString();
    }

    private computeBackoffMs(attempt: number): number {
        const exp = Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * 2 ** attempt);
        const jitter = Math.floor(Math.random() * Math.min(250, exp * 0.25));
        return exp + jitter;
    }

    private async requestJson(
        path: string,
        options: { query?: Record<string, string | undefined>; signal?: AbortSignal } = {},
    ): Promise<unknown> {
        const url = this.buildUrl(path, options.query);
        const headers = this.buildHeaders();

        for (let attempt = 0; ; attempt++) {
            if (options.signal?.aborted) {
                throw createAbortError();
            }

            let response: HttpResponse;
            try {
                response = await this.requestBuffer(url, {
                    headers,
                    signal: options.signal,
                });
            } catch (err) {
                if (
                    options.signal?.aborted ||
                    (err instanceof Error && err.name === 'AbortError')
                ) {
                    throw err;
                }
                if (attempt >= this.maxRetries) {
                    throw err;
                }
                await sleepWithSignal(this.computeBackoffMs(attempt), options.signal);
                continue;
            }

            const { status, body } = response;

            if (status >= 200 && status < 300) {
                try {
                    return JSON.parse(body.toString('utf8')) as unknown;
                } catch {
                    throw new ApiError(status, `Invalid JSON response from ${path}`);
                }
            }

            const message = extractErrorMessage(body, status);

            if (status === 401 || status === 403) {
                throw new UnauthorizedError(message, status);
            }

            if (status === 404) {
                throw new NotFoundError(message);
            }

            const retryable = status === 429 || status >= 500;
            if (!retryable || attempt >= this.maxRetries) {
                throw new ApiError(status, message);
            }

            await sleepWithSignal(this.computeBackoffMs(attempt), options.signal);
        }
    }

    async getGallery(
        galleryId: number | string,
        options: GetGalleryOptions = {},
    ): Promise<NormalizedGallery> {
        const normalizedId = String(galleryId).trim();
        if (!/^\d+$/.test(normalizedId)) {
            throw new ApiError(400, `Invalid gallery ID: ${galleryId}`);
        }

        const include = options.include?.filter(Boolean).join(',');
        const payload = await this.requestJson(`/api/v2/galleries/${normalizedId}`, {
            query: include ? { include } : undefined,
            signal: options.signal,
        });

        if (!isRecord(payload)) {
            throw new ApiError(500, 'Unexpected gallery response shape');
        }

        return normalizeGalleryPayload(payload);
    }

    async getCdnConfig(options: { signal?: AbortSignal } = {}): Promise<CdnConfig> {
        const payload = await this.requestJson('/api/v2/cdn', {
            signal: options.signal,
        });

        if (!isRecord(payload)) {
            throw new ApiError(500, 'Unexpected CDN config response shape');
        }

        return normalizeCdnConfig(payload);
    }

    async getFavoritesPage(options: GetFavoritesOptions = {}): Promise<FavoritesPage> {
        const page = Math.max(1, Math.floor(options.page ?? 1));
        const query: Record<string, string | undefined> = {
            page: String(page),
            sort: options.sort,
            q: options.q?.trim() || undefined,
        };

        const payload = await this.requestJson('/api/v2/favorites', {
            query,
            signal: options.signal,
        });

        if (!isRecord(payload)) {
            throw new ApiError(500, 'Unexpected favorites response shape');
        }

        const rawItems = Array.isArray(payload.result) ? payload.result : [];
        const items = rawItems
            .map(normalizeFavoriteItem)
            .filter((item): item is FavoriteGalleryItem => item !== null);

        const numPages = Math.max(1, asNumber(payload.num_pages ?? payload.numPages, 1));
        const perPage = Math.max(
            1,
            asNumber(payload.per_page ?? payload.perPage, items.length || 25),
        );
        const totalRaw = payload.total;
        const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : null;

        return {
            items,
            page,
            numPages,
            total,
            perPage,
        };
    }

    async *iterateFavorites(
        options: IterateFavoritesOptions = {},
    ): AsyncGenerator<FavoriteGalleryItem, void, unknown> {
        let page = Math.max(1, Math.floor(options.startPage ?? 1));
        const maxPages = options.maxPages !== undefined ? Math.max(0, options.maxPages) : undefined;
        let fetchedPages = 0;

        while (true) {
            if (options.signal?.aborted) {
                throw createAbortError();
            }
            if (maxPages !== undefined && fetchedPages >= maxPages) {
                return;
            }

            const response = await this.getFavoritesPage({
                page,
                sort: options.sort,
                q: options.q,
                signal: options.signal,
            });
            fetchedPages += 1;

            if (response.items.length === 0) {
                return;
            }

            for (const item of response.items) {
                yield item;
            }

            if (page >= response.numPages) {
                return;
            }

            page += 1;
        }
    }
}

function asStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().replace(/\/+$/, ''))
        .filter(Boolean);
}

function asNumberArray(value: unknown): number[] {
    if (!Array.isArray(value)) return [];
    return value.filter(
        (item): item is number => typeof item === 'number' && Number.isFinite(item),
    );
}

function normalizeCdnConfig(raw: Record<string, unknown>): CdnConfig {
    const imageServers = asStringArray(raw.image_servers ?? raw.imageServers);
    const thumbServers = asStringArray(raw.thumb_servers ?? raw.thumbServers);

    if (imageServers.length === 0 && thumbServers.length === 0) {
        throw new ApiError(500, 'CDN config response missing server lists');
    }

    return {
        imageServers,
        thumbServers,
    };
}

function normalizeFavoriteItem(raw: unknown): FavoriteGalleryItem | null {
    if (!isRecord(raw)) return null;

    const id = asNumber(raw.id);
    const mediaId = asString(raw.media_id ?? raw.mediaId);
    if (!id || !mediaId) return null;

    return {
        id,
        mediaId,
        englishTitle: asString(raw.english_title ?? raw.englishTitle),
        japaneseTitle:
            typeof (raw.japanese_title ?? raw.japaneseTitle) === 'string'
                ? ((raw.japanese_title ?? raw.japaneseTitle) as string)
                : null,
        numPages: asNumber(raw.num_pages ?? raw.numPages),
        numFavorites: asNumber(raw.num_favorites ?? raw.numFavorites),
        tagIds: asNumberArray(raw.tag_ids ?? raw.tagIds),
        blacklisted: raw.blacklisted === true,
    };
}
