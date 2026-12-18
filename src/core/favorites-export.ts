export interface ExportableFavorite {
    id: number;
    englishTitle?: string;
}

export interface FormatFavoritesTxtOptions {
    includeTitles?: boolean;
}

function sanitizeComment(value: string): string {
    return value.replace(/[\r\n]+/g, ' ').trim();
}

export function formatFavoritesAsTxt(
    items: ReadonlyArray<ExportableFavorite>,
    options: FormatFavoritesTxtOptions = {},
): string {
    if (items.length === 0) return '';

    const lines = items.map((item) => {
        if (!options.includeTitles || !item.englishTitle) {
            return String(item.id);
        }
        const title = sanitizeComment(item.englishTitle);
        return title ? `${item.id} # ${title}` : String(item.id);
    });

    return `${lines.join('\n')}\n`;
}
