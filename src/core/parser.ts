import { readFile } from 'node:fs/promises';

export interface ParseGalleryResult {
    ids: string[];
    invalid: string[];
}

const GALLERY_URL_RE = /^(?:https?:\/\/)?(?:www\.)?nhentai\.net\/g\/(\d+)\/?(?:[?#].*)?$/i;
const NUMERIC_ID_RE = /^\d+$/;

function extractGalleryId(token: string): string | null {
    if (NUMERIC_ID_RE.test(token)) {
        return token;
    }
    const urlMatch = GALLERY_URL_RE.exec(token);
    if (urlMatch?.[1]) {
        return urlMatch[1];
    }
    return null;
}

export function parseGalleryText(input: string): ParseGalleryResult {
    const seen = new Set<string>();
    const ids: string[] = [];
    const invalid: string[] = [];

    for (const rawLine of input.split(/\r?\n/)) {
        // Strip inline comments starting with '#'
        const withoutComment = rawLine.split('#', 1)[0] ?? '';
        const tokens = withoutComment.split(',');

        for (const rawToken of tokens) {
            const token = rawToken.trim();
            if (!token) continue;

            const id = extractGalleryId(token);
            if (!id) {
                invalid.push(token);
                continue;
            }

            if (!seen.has(id)) {
                seen.add(id);
                ids.push(id);
            }
        }
    }

    return { ids, invalid };
}

export async function parseGalleryFile(filePath: string): Promise<ParseGalleryResult> {
    const content = await readFile(filePath, 'utf8');
    return parseGalleryText(content);
}
