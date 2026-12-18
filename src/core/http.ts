import dns from 'node:dns';
import type http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import type { HttpResponse, RequestOptions } from './types.js';

const dnsCache = new Map<string, string>();
const pendingLookups = new Map<string, Promise<string | null>>();

interface DohAnswer {
    type?: number;
    data?: string;
}

interface DohResponse {
    Answer?: DohAnswer[];
}

function createAbortError(): Error {
    const err = new Error('The operation was aborted');
    err.name = 'AbortError';
    return err;
}

export function isNhentaiHost(host: string): boolean {
    const lower = host.toLowerCase();
    return lower === 'nhentai.net' || lower.endsWith('.nhentai.net');
}

export async function resolveDoh(host: string, timeoutMs = 5000): Promise<string | null> {
    const key = host.toLowerCase();
    const cached = dnsCache.get(key);
    if (cached) return cached;

    const inflight = pendingLookups.get(key);
    if (inflight) return inflight;

    const task = new Promise<string | null>((resolve) => {
        const req = https.get(
            `https://1.1.1.1/dns-query?name=${encodeURIComponent(key)}&type=A`,
            {
                headers: { accept: 'application/dns-json' },
                timeout: timeoutMs,
            },
            (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    resolve(null);
                    return;
                }

                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(
                            Buffer.concat(chunks).toString('utf8'),
                        ) as DohResponse;
                        const ip = parsed.Answer?.find(
                            (ans) => ans.type === 1 && typeof ans.data === 'string',
                        )?.data;
                        if (ip) {
                            dnsCache.set(key, ip);
                            resolve(ip);
                        } else {
                            resolve(null);
                        }
                    } catch {
                        resolve(null);
                    }
                });
            },
        );

        req.on('timeout', () => {
            req.destroy();
            resolve(null);
        });
        req.on('error', () => resolve(null));
    }).finally(() => {
        pendingLookups.delete(key);
    });

    pendingLookups.set(key, task);
    return task;
}

export function createDohLookup(): net.LookupFunction {
    return (hostname, options, callback) => {
        const cb = callback as unknown as (
            err: NodeJS.ErrnoException | null,
            address: string | dns.LookupAddress[],
            family?: number,
        ) => void;

        if (!isNhentaiHost(hostname)) {
            dns.lookup(hostname, options, callback);
            return;
        }

        void resolveDoh(hostname).then((ip) => {
            if (!ip) {
                dns.lookup(hostname, options, callback);
                return;
            }
            if (options?.all) {
                cb(null, [{ address: ip, family: 4 }]);
            } else {
                cb(null, ip, 4);
            }
        });
    };
}

function buildRedirectHeaders(
    headers: Record<string, string> | undefined,
    fromUrl: string,
    toUrl: string,
): Record<string, string> | undefined {
    if (!headers) return undefined;
    const from = new URL(fromUrl);
    const to = new URL(toUrl);
    if (from.origin === to.origin) return headers;

    const sanitized: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== 'authorization') {
            sanitized[key] = value;
        }
    }
    return sanitized;
}

const defaultLookup = createDohLookup();

export function requestBuffer(url: string, options: RequestOptions = {}): Promise<HttpResponse> {
    const {
        headers = {},
        timeoutMs = 30000,
        lookup = defaultLookup,
        maxRedirects = 3,
        signal,
    } = options;

    if (signal?.aborted) {
        return Promise.reject(createAbortError());
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        let req: http.ClientRequest | null = null;

        const finishResolve = (res: HttpResponse) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            resolve(res);
        };

        const finishReject = (err: unknown) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            reject(err);
        };

        const onAbort = () => {
            const abortErr = createAbortError();
            req?.destroy(abortErr);
            finishReject(abortErr);
        };

        signal?.addEventListener('abort', onAbort, { once: true });

        const request = https.get(url, { headers, timeout: timeoutMs, lookup }, (res) => {
            const status = res.statusCode ?? 0;
            const location = res.headers.location;

            if (location && status >= 300 && status < 400 && maxRedirects > 0) {
                res.resume();
                const nextUrl = new URL(location, url).toString();
                void requestBuffer(nextUrl, {
                    ...options,
                    headers: buildRedirectHeaders(options.headers, url, nextUrl),
                    maxRedirects: maxRedirects - 1,
                }).then(finishResolve, finishReject);
                return;
            }

            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
                finishResolve({
                    status,
                    headers: res.headers,
                    body: Buffer.concat(chunks),
                });
            });
            res.on('error', finishReject);
        });
        req = request;

        request.on('timeout', () => {
            request.destroy(new Error(`Request timed out after ${timeoutMs}ms: ${url}`));
        });
        request.on('error', finishReject);
    });
}
