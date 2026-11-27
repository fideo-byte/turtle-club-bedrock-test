const APP_PATH = '/turtle-club-bedrock-test/';
const RELEASE = '1.3.1-1';
const CACHE_PREFIX = 'tc:bedrock-test:shell:';
const CACHE = CACHE_PREFIX + RELEASE;
const OWNED_CACHE = /^tc:bedrock-test:shell:\d+\.\d+\.\d+-\d+$/;
const BASE = new URL(self.registration.scope);
const SCOPED = BASE.origin === self.location.origin && BASE.pathname === APP_PATH;
const SHELL = new URL('index.html', BASE).href;
const ASSETS = new Map([
  [SHELL, 'text/html'],
  [new URL('manifest.webmanifest', BASE).href, 'application/manifest+json'],
  [new URL('icon-192.png', BASE).href, 'image/png'],
  [new URL('icon-512.png', BASE).href, 'image/png']
]);

async function fetchReleaseAsset(url, type) {
  const response = await fetch(url, { cache: 'reload', redirect: 'error', credentials: 'omit' });
  const contentType = response.headers.get('content-type')?.split(';')[0].trim();
  const manifestJSON = type === 'application/manifest+json' && contentType === 'application/json';
  if (!response.ok || (contentType !== type && !manifestJSON)) {
    throw new Error('Could not prepare an application asset.');
  }
  if (url === SHELL && !(await response.clone().text()).includes(
    '<meta name="turtle-club-release" content="' + RELEASE + '">'
  )) {
    throw new Error('The application shell does not match this worker release.');
  }
  return response;
}

async function prepareRelease() {
  if (!SCOPED) throw new Error('Unexpected Turtle Club test scope.');
  const responses = await Promise.all([...ASSETS].map(async ([url, type]) =>
    [url, await fetchReleaseAsset(url, type)]));
  if (self.registration.active && await caches.has(CACHE)) {
    throw new Error('Increment the release before replacing an active shell cache.');
  }
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(responses.map(([url, response]) => cache.put(url, response)));
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
}

self.addEventListener('install', event => {
  event.waitUntil(prepareRelease());
});

self.addEventListener('activate', event => {
  if (!SCOPED) return;
  event.waitUntil((async () => {
    try {
      const names = await caches.keys();
      await Promise.all(names.filter(name => name !== CACHE && OWNED_CACHE.test(name))
        .map(name => caches.delete(name)));
    } finally {
      await self.clients.claim();
    }
  })());
});

function appNavigation(url) {
  return url.origin === BASE.origin &&
    (url.pathname === APP_PATH || url.pathname === APP_PATH + 'index.html');
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (!SCOPED || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    if (!appNavigation(url)) return;
    event.respondWith((async () => {
      try {
        const cache = await caches.open(CACHE);
        const shell = await cache.match(SHELL);
        if (shell) return shell;
        const response = await fetchReleaseAsset(SHELL, ASSETS.get(SHELL));
        // If CacheStorage is full, the matching online shell can still run.
        try { await cache.put(SHELL, response.clone()); } catch {}
        return response;
      } catch {
        return new Response(
          'The offline app shell is unavailable. Close all Turtle Club test windows, then reopen while online.',
          { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
        );
      }
    })());
    return;
  }
  if (url.href === SHELL || !ASSETS.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(url.href) || fetch(request);
  })());
});

self.addEventListener('message', event => {
  if (!SCOPED || !event.source?.url || !appNavigation(new URL(event.source.url))) return;
  const reply = event.ports[0];
  if (event.data === 'release') {
    reply?.postMessage(RELEASE);
  } else if (event.data === 'activate-release') {
    event.waitUntil((async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (windows.some(client => client.id !== event.source.id && appNavigation(new URL(client.url)))) {
        reply?.postMessage('other-windows');
        return;
      }
      await self.skipWaiting();
      reply?.postMessage('accepted');
    })().catch(() => reply?.postMessage('failed')));
  }
});
