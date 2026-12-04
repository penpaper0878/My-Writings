/* =============================================================================
   sw.js — the offline cache.

   Everything is network-first. When the connection works, the reader gets the
   current code and the current writing, always; the cache is only a fallback
   for when it does not. (Serving cached code first looks faster, but it means
   a fix keeps not running until the second visit after it ships.)

   Rules learned the hard way:

   * Never invent a response. This worker used to answer a failed request for
     the content file with an empty "{}", which the page took for a real, empty
     site — and an admin who then published wrote that emptiness over their
     actual writing. A failed request now fails, visibly.

   * Cache the content file under one stable key. The page asks for it with a
     cache-busting ?v=…, and caching each of those separately meant an offline
     fallback that could never match, plus a cache that grew on every visit.

   * A slow connection is not a dead one. This worker used to give up after
     four seconds and hand over the copy saved on the last visit — on mobile
     data that was most visits, so phones kept showing old writing while the
     computer showed the new. It now waits for the network, and if it ever
     does fall back while online, it says so (X-Writings-Cache) so the page can
     tell the reader and fetch the newest writing another way.

   * GitHub can stop serving a site that is still deployed; every address then
     answers "There isn't a GitHub Pages site here". For a file this device
     already has, that answer is treated like being offline: the saved copy is
     used instead of a dead end.
   ========================================================================== */

var CACHE_PREFIX = 'writings-';
// Bump this whenever the app's own files change, so old caches are cleared.
var CACHE = CACHE_PREFIX + 'v4';

// Only after this much silence does an online reader get the saved copy.
var NETWORK_PATIENCE_MS = 15000;

// GitHub's text for an address with no site behind it.
var NO_SITE = 'There isn\'t a GitHub Pages site here';

var SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/css/app.css',
  './assets/js/store.js',
  './assets/js/i18n.js',
  './assets/js/theme.js',
  './assets/js/ui.js',
  './assets/js/rich.js',
  './assets/js/views.js',
  './assets/js/share.js',
  './assets/js/publish.js',
  './assets/js/editor.js',
  './assets/js/settings.js',
  './assets/js/feedback.js',
  './assets/js/app.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      // One missing file must not stop the whole worker installing. 'reload'
      // skips the browser's own HTTP cache, which GitHub Pages lets keep a
      // file for ten minutes — long enough to store the previous version.
      return Promise.all(SHELL.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () { return null; });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

// Versions whose pages cannot reload themselves when a newer worker arrives.
// They served the code from cache first, so without a nudge the author kept
// seeing the old site until a second refresh.
var SILENT_VERSIONS = [CACHE_PREFIX + 'v1', CACHE_PREFIX + 'v2'];

self.addEventListener('activate', function (event) {
  var replacedSilent = false;
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        // Only our own old versions. Instatements at the site root keeps a
        // cache of its own on this same origin.
        if (key.indexOf(CACHE_PREFIX) !== 0 || key === CACHE) return null;
        if (SILENT_VERSIONS.indexOf(key) !== -1) replacedSilent = true;
        return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
      .then(function () {
        if (!replacedSilent) return null;
        return self.clients.matchAll({ type: 'window' }).then(function (windows) {
          windows.forEach(function (w) {
            try { w.navigate(w.url); } catch (err) { /* older browsers: next visit */ }
          });
        });
      })
  );
});

/* The same address without its query string, so ?v=123 and ?v=456 share one
   cache entry. */
function stableKey(url) {
  return url.origin + url.pathname;
}

/* Photos live under data/media/ named by their own fingerprint, so a name
   never changes meaning: once fetched, the saved copy is always right. */
function isMedia(url) {
  return /\/data\/media\/[^/]+$/.test(url.pathname);
}

/* Revalidate with the site instead of trusting the browser's HTTP cache.
   A navigation keeps its own redirect handling; building a request from it
   can fail in older browsers, which then just use it as it came. */
function revalidating(request) {
  try {
    if (request.mode === 'navigate') return new Request(request, { cache: 'no-cache' });
    return new Request(request.url, { cache: 'no-cache', credentials: 'same-origin' });
  } catch (err) {
    return request;
  }
}

/* The saved copy, labelled so the page knows it is not from the site. */
function savedCopy(key, navigate) {
  return caches.match(key).then(function (cached) {
    if (!cached && navigate) return caches.match(new URL('./index.html', self.registration.scope).href);
    return cached;
  }).then(function (cached) {
    if (!cached) return null;
    var headers = new Headers(cached.headers);
    headers.set('X-Writings-Cache', 'saved-copy');
    return cached.blob().then(function (body) {
      return new Response(body, { status: cached.status, statusText: cached.statusText, headers: headers });
    });
  });
}

function keep(key, response) {
  if (!response || !response.ok || response.type !== 'basic' || response.redirected) return;
  var copy = response.clone();
  caches.open(CACHE).then(function (cache) { cache.put(key, copy); });
}

function networkFirst(request, key) {
  var navigate = request.mode === 'navigate';

  return new Promise(function (resolve) {
    var settled = false;
    function settle(response) {
      if (settled || !response) return false;
      settled = true;
      resolve(response);
      return true;
    }

    var patience = setTimeout(function () {
      savedCopy(key, navigate).then(settle);
    }, NETWORK_PATIENCE_MS);

    fetch(revalidating(request)).then(function (response) {
      if (response.status !== 404 || response.type !== 'basic') {
        keep(key, response);
        return response;
      }
      // A file that is really gone says so. The whole site gone is an outage.
      return response.clone().text().then(function (body) {
        if (body.indexOf(NO_SITE) === -1) return response;
        return savedCopy(key, navigate).then(function (copy) { return copy || response; });
      });
    }).then(function (response) {
      clearTimeout(patience);
      settle(response);
    }, function () {
      clearTimeout(patience);
      savedCopy(key, navigate).then(function (copy) {
        // Say plainly that it failed. Never make something up.
        if (!settle(copy)) settle(new Response('', { status: 503, statusText: 'Offline' }));
      });
    });
  });
}

function cacheFirst(request, key) {
  return caches.match(key).then(function (cached) {
    if (cached) return cached;
    return fetch(request).then(function (response) {
      keep(key, response);
      return response;
    });
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url = new URL(request.url);
  // Google Fonts and the GitHub API go straight to the network, uncached.
  if (url.origin !== self.location.origin) return;
  // Only this site's own folder; Instatements at the root has its own worker.
  var scopePath = new URL(self.registration.scope).pathname;
  if (url.pathname.indexOf(scopePath) !== 0) return;

  var key = stableKey(url);
  event.respondWith(isMedia(url) ? cacheFirst(request, key) : networkFirst(request, key));
});
