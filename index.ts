import { NHentaiClient } from './src/core/client.ts';

const client = new NHentaiClient({
    token: "uAGdT_zx-coOp2ggQTmAqmjBc4SA8_lmPBxo9PmX6Ug",
    baseUrl: "https://nhentai.net/",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    maxRetries: 3,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 10000,
});

async function main() {
    try {
        const gallery = await client.getGallery('260290');
        console.log(gallery);
    } catch (error) {
        console.error(error);
    }
}

main();