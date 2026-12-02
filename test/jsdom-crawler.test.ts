import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';

import { createJSDOMRouter, JSDOMCrawler, MemoryStorageBackend, serviceLocator } from '../src/index.js';

const router = new Map<string, http.RequestListener>();
router.set('/', (_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!DOCTYPE html><html><head><title>Example Domain</title></head><body><p>Hello, world!</p></body></html>`);
});

router.set('/list', (_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!DOCTYPE html><html><head><title>List</title></head><body><ul><li>a</li><li>b</li></ul></body></html>`);
});

router.set('/script', (_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
        `<!DOCTYPE html><html><head><title>Script</title></head><body><script>document.body.insertAdjacentHTML('beforeend', '<p id="added">from script</p>')</script></body></html>`,
    );
});

for (const depth of [0, 1, 2]) {
    router.set(`/depth-${depth}`, (_req, res) => {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(
            `<!DOCTYPE html><html><head><title>Depth ${depth}</title></head><body><a href="/depth-${depth + 1}">link</a></body></html>`,
        );
    });
}

let server: http.Server;
let url: string;

beforeAll(async () => {
    server = http.createServer((request, response) => {
        try {
            const requestUrl = new URL(request.url!, 'http://localhost');
            router.get(requestUrl.pathname)!(request, response);
        } catch {
            response.destroy();
        }
    });

    await new Promise<void>((resolve) =>
        server.listen(() => {
            url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            resolve();
        }),
    );
});

afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
    serviceLocator.reset();
    serviceLocator.setStorageBackend(new MemoryStorageBackend());
});

test('works', async () => {
    const results: string[] = [];

    const crawler = new JSDOMCrawler({
        maxRequestRetries: 0,
        requestHandler: ({ window }) => {
            results.push(window.document.title, window.document.querySelector('p')!.textContent!);
        },
    });

    await crawler.run([url]);

    expect(results).toStrictEqual(['Example Domain', 'Hello, world!']);
});

test('enqueueLinks respects maxCrawlDepth', async () => {
    const titles: string[] = [];

    const crawler = new JSDOMCrawler({
        maxCrawlDepth: 1,
        maxRequestsPerCrawl: 10, // to avoid accidental runaway
        requestHandler: async ({ window, enqueueLinks }) => {
            titles.push(window.document.title);
            await enqueueLinks();
        },
    });

    await crawler.run([`${url}/depth-0`]);

    expect(titles).toEqual(['Depth 0', 'Depth 1']);
});

test('exposes the DOM helpers', async () => {
    const results: unknown[] = [];

    const crawler = new JSDOMCrawler({
        maxRequestRetries: 0,
        requestHandler: async ({ document, body, querySelectorAll, querySelectorOne, parseWithCheerio }) => {
            const items = await querySelectorAll('li');
            const first = await querySelectorOne('li');
            const $ = await parseWithCheerio('ul');

            results.push(
                document.title,
                Array.from(items, (li) => li.textContent),
                first.textContent,
                $('li').last().text(),
                body.includes('<ul>'),
            );
        },
    });

    await crawler.run([`${url}/list`]);

    expect(results).toStrictEqual(['List', ['a', 'b'], 'a', 'b', true]);
});

test('runScripts executes page scripts', async () => {
    const results: (string | null | undefined)[] = [];

    const crawler = new JSDOMCrawler({
        runScripts: true,
        hideInternalConsole: true,
        maxRequestRetries: 0,
        requestHandler: async ({ window, waitForSelector }) => {
            await waitForSelector('#added');
            results.push(window.document.querySelector('#added')?.textContent);
        },
    });

    await crawler.run([`${url}/script`]);

    expect(results).toStrictEqual(['from script']);
});

test('createJSDOMRouter routes by label', async () => {
    const titles: string[] = [];

    const jsdomRouter = createJSDOMRouter();
    jsdomRouter.addHandler('detail', async ({ window }) => {
        titles.push(`detail: ${window.document.title}`);
    });
    jsdomRouter.addDefaultHandler(async ({ window, enqueueLinks }) => {
        titles.push(`default: ${window.document.title}`);
        await enqueueLinks({ label: 'detail' });
    });

    const crawler = new JSDOMCrawler({ maxRequestsPerCrawl: 10, requestHandler: jsdomRouter });

    await crawler.run([`${url}/depth-0`]);

    expect(titles).toEqual(['default: Depth 0', 'detail: Depth 1']);
});

test('rejects unknown options', () => {
    // @ts-expect-error unknown option
    expect(() => new JSDOMCrawler({ foo: 'bar' })).toThrow();
});
