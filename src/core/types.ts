import type net from 'node:net';

export interface GalleryTitle {
    english: string;
    japanese: string | null;
    pretty: string;
}

export interface NormalizedImage {
    path: string;
    w: number;
    h: number;
    number?: number;
}

export interface NormalizedGallery {
    id: number;
    mediaId: string;
    title: GalleryTitle;
    tags: unknown[];
    numPages: number;
    cover: NormalizedImage;
    pages: NormalizedImage[];
}

export interface HttpResponse {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
}

export interface RequestOptions {
    headers?: Record<string, string>;
    timeoutMs?: number;
    lookup?: net.LookupFunction;
    maxRedirects?: number;
    signal?: AbortSignal;
}

export type RequestBufferFn = (url: string, options?: RequestOptions) => Promise<HttpResponse>;

export interface NHentaiClientOptions {
    token?: string;
    apiKey?: string;
    baseUrl?: string;
    userAgent?: string;
    requestBuffer?: RequestBufferFn;
    maxRetries?: number;
    retryBaseDelayMs?: number;
    retryMaxDelayMs?: number;
}

export class ApiError extends Error {
    readonly statusCode: number;

    constructor(statusCode: number, message: string) {
        super(message);
        this.name = 'ApiError';
        this.statusCode = statusCode;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export class UnauthorizedError extends ApiError {
    constructor(message: string, statusCode: 401 | 403 = 401) {
        super(statusCode, message);
        this.name = 'UnauthorizedError';
    }
}

export class NotFoundError extends ApiError {
    constructor(message: string) {
        super(404, message);
        this.name = 'NotFoundError';
    }
}

export interface CdnConfig {
    imageServers: string[];
    thumbServers: string[];
}

export type FavoriteSort = 'favorited' | 'newest' | 'oldest' | 'popular';

export interface FavoriteGalleryItem {
    id: number;
    mediaId: string;
    englishTitle: string;
    japaneseTitle: string | null;
    numPages: number;
    numFavorites: number;
    tagIds: number[];
    blacklisted: boolean;
}

export interface FavoritesPage {
    items: FavoriteGalleryItem[];
    page: number;
    numPages: number;
    total: number | null;
    perPage: number;
}

export interface GetFavoritesOptions {
    page?: number;
    sort?: FavoriteSort;
    q?: string;
    signal?: AbortSignal;
}

export interface IterateFavoritesOptions extends Omit<GetFavoritesOptions, 'page'> {
    startPage?: number;
    maxPages?: number;
}
