import type net from 'node:net';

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
