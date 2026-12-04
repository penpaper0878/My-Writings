/* =============================================================================
   publish.js — writes the site's content back into its own GitHub repository.

   This is the piece that makes "free forever" literal. There is no server and
   no database: your writing is a JSON file in a Git repo, GitHub Pages serves
   it, and publishing is a commit. Nothing to renew, nothing to bill, and every
   version you ever published stays in the repo's history.

   The token never leaves this browser. It is not in any file the site serves,
   so a visitor has nothing to find — which is why "only I can upload" holds
   even though every line of this code is public.
   ========================================================================== */
(function (global) {
  'use strict';

  var API = 'https://api.github.com';
  var el = UI.el, t = function () { return I18n.t.apply(I18n, arguments); };

  function data() { return Store.state.data; }
  function token() { return (Store.adminSession().token || '').trim(); }

  /* GitHub wants base64, and the content is full of Gujarati and Devanagari —
     so btoa() alone would throw. Encode to UTF-8 bytes first. */
  function toBase64(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    var CHUNK = 0x8000;   // chunked, or a long site blows the argument limit
    for (var i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }

  /* Work out the repo from the URL the site is being served from, so the admin
     does not have to type it. Handles both user.github.io and project pages. */
  function guessTarget() {
    var host = global.location.hostname || '';
    var parts = global.location.pathname.split('/').filter(Boolean);
    var out = { owner: '', repo: '', path: '' };

    var match = host.match(/^([\w-]+)\.github\.io$/i);
    if (match) {
      out.owner = match[1];
      if (parts.length) {
        // user.github.io/<repo>/<...>/index.html  → project page
        out.repo = parts[0];
        var rest = parts.slice(1).filter(function (p) { return !/\.html?$/i.test(p); });
        out.path = (rest.length ? rest.join('/') + '/' : '') + 'data/content.json';
      } else {
        out.repo = host;                      // user.github.io itself
        out.path = 'data/content.json';
      }
    }
    return out;
  }

  function config() {
    var p = data().publish;
    return {
      owner: (p.owner || '').trim(),
      repo: (p.repo || '').trim(),
      branch: (p.branch || 'main').trim(),
      path: (p.path || 'writings/data/content.json').trim().replace(/^\/+/, '')
    };
  }

  function headers() {
    return {
      'Authorization': 'Bearer ' + token(),
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
  }

  /* Turn GitHub's HTTP codes into something an author can act on. */
  function describeError(res, body) {
    var msg = (body && body.message) || ('HTTP ' + res.status);
    if (res.status === 401) {
      return 'GitHub no longer accepts the token saved on this device — most likely it has expired. ' +
             'Make a new one in Settings → Publish (choose "No expiration") and paste it in.';
    }
    if (res.status === 403) {
      if (/rate limit/i.test(msg)) return 'GitHub rate limit reached. Try again in a few minutes.';
      return 'The token does not have permission to write to this repository. ' +
             'It needs "Contents: Read and write" for this repo.';
    }
    if (res.status === 404) {
      return 'Repository or branch not found. Check the owner, repository and branch names — ' +
             'and that the token can see this repository.';
    }
    if (res.status === 409) return 'The file changed on GitHub while publishing.';
    if (res.status === 422) return 'GitHub refused the commit: ' + msg;
    return msg;
  }

  function apiJson(res) {
    return res.json().catch(function () { return {}; });
  }

  /* An Error that remembers the HTTP status, so a failure can be told apart
     — an expired token from a typo in the repository name. */
  function httpError(res, body) {
    var err = new Error(describeError(res, body));
    err.status = res.status;
    return err;
  }

  /* fetch() rejects with a bare "Failed to fetch" whenever the request never
     reaches GitHub at all — no connection, a blocked host, or a page served
     from somewhere that is not allowed to call the API. That message tells an
     author nothing they can act on, so name the real possibilities instead. */
  function networkError(err) {
    var offline = global.navigator && global.navigator.onLine === false;
    var message = offline
      ? 'You appear to be offline. Publishing needs a connection to GitHub — your writing is saved here ' +
        'and will still be waiting when you are back online.'
      : 'Could not reach GitHub at all. Three things do this: no connection; opening this site from a ' +
        'preview or copied link instead of its own address, which browsers do not allow to call GitHub; ' +
        'or an extension or network blocking api.github.com.';
    var wrapped = new Error(message);
    wrapped.cause = err;
    wrapped.network = true;
    return wrapped;
  }

  /* Every call to GitHub goes through here, so a dead network reads the same
     way wherever it happens. */
  function apiFetch(url, init) {
    return fetch(url, init).catch(function (err) {
      // A real HTTP error resolves; only a failed request rejects.
      throw networkError(err);
    });
  }

  /* Fetch the file's current blob SHA. Null means the file is not there yet,
     which is a normal first publish, not an error. */
  function contentsUrl(cfg) {
    return API + '/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' +
      cfg.path.split('/').map(encodeURIComponent).join('/');
  }

  /* GitHub returns file contents as base64 of UTF-8 bytes. atob() alone would
     mangle every Gujarati and Devanagari character, so decode the bytes. */
  function decodeBase64Utf8(b64) {
    var bin = atob(String(b64 || '').replace(/\s+/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  /* GitHub answering out of date for a moment — it happened right after a
     burst of photo uploads. Nothing has been written; asking again shortly
     is the cure. */
  function notYet(message) {
    var err = new Error(message + ' Nothing was changed — press Publish again in a minute.');
    err.retryable = true;
    return err;
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /* What is actually live in the repository right now — sha and parsed
     content. This is the source of truth a publish has to respect; the copy
     this page loaded may be stale, or may never have loaded at all.
     expectFile: this device has loaded the site, so the file exists. A 404
     is then GitHub lagging, never "nothing published yet" — treating it as
     a first publish once sent a write with no sha (GitHub refused it). */
  function fetchRemote(cfg, opts) {
    var url = contentsUrl(cfg) + '?ref=' + encodeURIComponent(cfg.branch);
    var expectFile = !!(opts && opts.expectFile);

    return apiFetch(url, { headers: headers(), cache: 'no-store' }).then(function (res) {
      if (res.status === 404) {
        if (expectFile) throw notYet('GitHub could not find your content file just now.');
        return { sha: null, data: null };
      }
      if (!res.ok) return apiJson(res).then(function (b) { throw httpError(res, b); });
      return apiJson(res).then(function (meta) {
        if (meta.content && meta.encoding === 'base64') {
          return { sha: meta.sha, text: decodeBase64Utf8(meta.content) };
        }
        // Over 1 MB the contents API leaves the body out; the blob API has it.
        if (!meta.sha) throw notYet('GitHub did not say which version of your content file is live.');
        var blobUrl = API + '/repos/' + cfg.owner + '/' + cfg.repo + '/git/blobs/' + meta.sha;
        return apiFetch(blobUrl, { headers: headers(), cache: 'no-store' }).then(function (bres) {
          if (!bres.ok) return apiJson(bres).then(function (b) { throw httpError(bres, b); });
          return apiJson(bres).then(function (blob) {
            return { sha: meta.sha, text: decodeBase64Utf8(blob.content) };
          });
        });
      });
    }).then(function (r) {
      if (r.data !== undefined) return r;
      var parsed = null;
      try { parsed = r.text ? JSON.parse(r.text) : null; } catch (err) { parsed = null; }
      return { sha: r.sha, data: Store.looksLikeContent(parsed) ? parsed : null };
    });
  }

  function currentSha(cfg) {
    return fetchRemote(cfg).then(function (r) { return r.sha; });
  }

  /* ---------------------------------------------------------------- photos  */
  /* Photos are picked on this device as data: URLs. Inside content.json they
     made the file far too heavy for phones (three pictures: 750 KB), so each
     is stored once in the repository as data/media/<sha1>.<ext>, beside the
     content file, and the content refers to it as ./data/media/<sha1>.<ext>.
     The name is the photo's own fingerprint: the same photo is never stored
     twice, and a name can never come to mean a different picture. Photos go
     up before the content, so the content never names a missing file. */

  var INLINE_PHOTO = /^data:image\/(png|jpe?g|webp|gif|avif);base64,([A-Za-z0-9+/=]+)$/i;
  var EXTENSION = { png: 'png', jpeg: 'jpg', jpg: 'jpg', webp: 'webp', gif: 'gif', avif: 'avif' };

  function inlinePhotos(node, found) {
    if (typeof node === 'string') {
      if (INLINE_PHOTO.test(node)) found[node] = true;
    } else if (Array.isArray(node)) {
      node.forEach(function (item) { inlinePhotos(item, found); });
    } else if (node && typeof node === 'object') {
      Object.keys(node).forEach(function (k) { inlinePhotos(node[k], found); });
    }
    return found;
  }

  /* Swaps every string that is a key of map for its value. Own keys only, so a
     poem titled "constructor" is never mistaken for a built-in. */
  function replaceStrings(node, map) {
    var swap = function (s) { return typeof s === 'string' && Object.prototype.hasOwnProperty.call(map, s); };
    if (Array.isArray(node)) {
      node.forEach(function (item, i) {
        if (swap(item)) node[i] = map[item];
        else replaceStrings(item, map);
      });
    } else if (node && typeof node === 'object') {
      Object.keys(node).forEach(function (k) {
        if (swap(node[k])) node[k] = map[node[k]];
        else replaceStrings(node[k], map);
      });
    }
  }

  function describePhoto(uri) {
    var m = INLINE_PHOTO.exec(uri);
    var bin = atob(m[2]);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return global.crypto.subtle.digest('SHA-1', bytes).then(function (hash) {
      var hex = Array.prototype.map.call(new Uint8Array(hash), function (b) {
        return b.toString(16).padStart(2, '0');
      }).join('');
      var name = hex + '.' + EXTENSION[m[1].toLowerCase()];
      return { uri: uri, name: name, base64: m[2], ref: './data/media/' + name };
    });
  }

  function mediaDir(cfg) {
    return cfg.path.replace(/[^/]*$/, '') + 'media/';
  }

  function repoUrl(cfg, path) {
    return API + '/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' +
      path.split('/').map(encodeURIComponent).join('/');
  }

  /* Names already stored, so a publish uploads only what is new. */
  function storedPhotos(cfg) {
    var url = repoUrl(cfg, mediaDir(cfg).replace(/\/$/, '')) + '?ref=' + encodeURIComponent(cfg.branch);
    return apiFetch(url, { headers: headers(), cache: 'no-store' }).then(function (res) {
      if (res.status === 404) return {};
      if (!res.ok) return apiJson(res).then(function (b) { throw httpError(res, b); });
      return apiJson(res).then(function (list) {
        var names = {};
        (Array.isArray(list) ? list : []).forEach(function (item) { names[item.name] = true; });
        return names;
      });
    });
  }

  function uploadPhoto(cfg, photo) {
    return apiFetch(repoUrl(cfg, mediaDir(cfg) + photo.name), {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers()),
      body: JSON.stringify({ message: 'Add a photo', content: photo.base64, branch: cfg.branch })
    }).then(function (res) {
      // 422 here means the file is already there — the same photo, by its name.
      if (res.ok || res.status === 422) return;
      return apiJson(res).then(function (b) { throw httpError(res, b); });
    });
  }

  /* Uploads the payload's inline photos and swaps each for its file. Resolves
     with the refs that are new to the repository. onPhoto(i, n) reports
     progress — a dozen photos take half a minute. */
  function storePhotos(cfg, payload, onPhoto) {
    var uris = Object.keys(inlinePhotos(payload, {}));
    if (!uris.length) return Promise.resolve([]);
    return Promise.all(uris.map(describePhoto)).then(function (photos) {
      return storedPhotos(cfg).then(function (stored) {
        var fresh = photos.filter(function (p, i) {
          // Two inline copies of one photo upload once.
          return !stored[p.name] && photos.map(function (x) { return x.name; }).indexOf(p.name) === i;
        });
        // One at a time: parallel commits to one branch collide.
        return fresh.reduce(function (chain, photo, i) {
          return chain.then(function () {
            if (onPhoto) onPhoto(i + 1, fresh.length);
            return uploadPhoto(cfg, photo);
          });
        }, Promise.resolve()).then(function () {
          var map = {};
          photos.forEach(function (p) { map[p.uri] = p.ref; });
          replaceStrings(payload, map);
          return fresh.map(function (p) { return p.ref; });
        });
      });
    });
  }

  function putFile(cfg, sha, content, message) {
    var url = API + '/repos/' + cfg.owner + '/' + cfg.repo + '/contents/' +
      cfg.path.split('/').map(encodeURIComponent).join('/');

    return apiFetch(url, {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers()),
      body: JSON.stringify({
        message: message,
        content: toBase64(content),
        branch: cfg.branch,
        sha: sha || undefined
      })
    }).then(function (res) {
      if (!res.ok) return apiJson(res).then(function (b) {
        var err = httpError(res, b);
        // Someone else's write landed first (409), or the version this
        // publish read was out of date (422 about the sha): read and retry.
        err.retryable = res.status === 409 || (res.status === 422 && /\bsha\b/i.test((b && b.message) || ''));
        throw err;
      });
      return apiJson(res);
    });
  }

  /* ------------------------------------------------------------------ test  */

  function test() {
    var cfg = config();
    if (!token()) return Promise.reject(new Error('Paste a GitHub token first.'));
    if (!cfg.owner || !cfg.repo) return Promise.reject(new Error('Fill in the owner and repository.'));

    return apiFetch(API + '/repos/' + cfg.owner + '/' + cfg.repo, { headers: headers() })
      .then(function (res) {
        if (!res.ok) return apiJson(res).then(function (b) { throw httpError(res, b); });
        return apiJson(res);
      })
      .then(function (repo) {
        if (repo.permissions && repo.permissions.push === false) {
          throw new Error('The token can read ' + cfg.owner + '/' + cfg.repo + ' but not write to it. ' +
                          'Give it "Contents: Read and write".');
        }
        return currentSha(cfg).then(function (sha) {
          return 'Connected to ' + repo.full_name + ' (' + cfg.branch + '). ' +
            (sha ? 'The content file is there and can be updated.'
                 : 'The content file does not exist yet — it will be created on first publish.');
        });
      });
  }

  /* ------------------------------------------------------- the file itself  */

  /* Exactly what a publish commits. Kept in one place so the manual route and
     the automatic one can never drift apart and produce different files. */
  function contentFile() {
    var payload = Store.exportData();
    payload.updatedAt = new Date().toISOString();
    return { payload: payload, text: JSON.stringify(payload, null, 2) + '\n' };
  }

  /* Counted from the file actually being written, which after a merge can
     hold more than this device had on screen. */
  function commitMessageFor(data) {
    var c = { all: 0, poem: 0, blog: 0, quote: 0 };
    (data.entries || []).forEach(function (e) {
      c.all++;
      if (c[e.type] !== undefined) c[e.type]++;
    });
    return 'Update writings — ' + c.all + ' pieces (' +
      c.poem + ' poems, ' + c.blog + ' blogs, ' + c.quote + ' quotes)';
  }

  function commitMessage() {
    return commitMessageFor(Store.state.data);
  }

  /* The escape hatch when GitHub's token screens will not cooperate. Downloads
     the same file for the author to upload through GitHub's web interface. */
  function downloadContentFile() {
    // This route uploads by hand and cannot merge with the live file, so it
    // must never hand out a file built from nothing.
    if (!Store.canEdit()) {
      UI.toast('Your writing has not loaded on this device yet, so there is nothing safe to ' +
               'download. Reload the page and try again.', 'error', 8000);
      return;
    }
    var file = contentFile();
    UI.downloadBlob(
      new Blob([file.text], { type: 'application/json' }),
      'content.json'
    );
    UI.toast('Saved. Upload it to ' + config().path + ' on GitHub.', 'ok', 6000);
  }

  /* --------------------------------------------------------------- publish  */

  var inFlight = false;

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* Tell the author, in words, what the merge did for them. Silence here is
     how they would find out later that a poem came back, or did not. */
  function describeMerge(report) {
    var bits = [];
    if (report.kept) bits.push('kept ' + plural(report.kept, 'piece', 'pieces') +
      ' from your live site that this device did not have');
    if (report.updated) bits.push('took the newer version of ' +
      plural(report.updated, 'piece', 'pieces') + ' edited on another device');
    if (report.settings.length) bits.push('kept your live site settings');
    return bits.length ? bits.join(', ') : '';
  }

  function publish() {
    if (inFlight) return Promise.resolve();
    if (!Store.canEdit()) {
      UI.toast('Your writing has not loaded on this device yet. Reload the page — publishing ' +
               'now could not show you what it was about to change.', 'error', 8000);
      return Promise.resolve();
    }

    var cfg = config();
    if (!token() || !cfg.owner || !cfg.repo) {
      UI.toast('Set up publishing first — owner, repository and token.', 'error');
      Editor.openSettings('publish');
      return Promise.resolve();
    }

    inFlight = true;
    // Stays up until the publish ends, however many photos it carries.
    var note = UI.toast(t('admin.publishing'), null, 10 * 60 * 1000);
    var say = function (text) {
      var span = note.querySelector('span');
      if (span) span.textContent = text;
    };

    /* Photos first. Each is a commit of its own, and right after a burst of
       them GitHub can answer out of date for a moment — on 4 December 2026 a
       publish of twelve photos then read the content file as missing and
       wrote without its version, which GitHub refused. So the live file is
       read only after the photos are in, right before it is written.

       Then: read what is live, fold it into this device's copy, write that.
       The fold keeps anything this device did not deliberately delete, so a
       publish from a device that loaded nothing — or loaded an old version —
       can no longer wipe the site. If GitHub refuses the write (another
       publish landed first, or the version read was out of date) or lags,
       wait a little, read again, redo the merge, and try again. */
    var uploaded = [];   // photos stored on any attempt, not yet on GitHub Pages
    var TRIES = 5;
    function attempt(tries) {
      return storePhotos(cfg, Store.exportData(), function (i, n) {
        say('Publishing… photo ' + i + ' of ' + n);
      }).then(function (refs) {
        uploaded = uploaded.concat(refs);
        say(t('admin.publishing'));
        return refs.length ? wait(1500) : null;
      }).then(function () {
        return fetchRemote(cfg, { expectFile: !!Store.state.published });
      }).then(function (remote) {
        var merged = Store.mergeForPublish(remote.data);
        var payload = merged.data;
        // Swaps the photos for their files. Uploads only what the live file
        // itself still carried inline (content from before photos moved out).
        return storePhotos(cfg, payload).then(function (refs) {
          uploaded = uploaded.concat(refs);
          payload.updatedAt = new Date().toISOString();
          var text = JSON.stringify(payload, null, 2) + '\n';
          return putFile(cfg, remote.sha, text, commitMessageFor(payload)).then(function () {
            return { payload: payload, report: merged.report };
          });
        });
      }).catch(function (err) {
        if (err.retryable && tries < TRIES) {
          say('Publishing… GitHub is catching up, trying again');
          return wait(2000 * tries).then(function () { return attempt(tries + 1); });
        }
        throw err;
      });
    }

    return attempt(1)
      .then(function (result) {
        Store.markMediaWaiting(uploaded);
        Store.markPublished(result.payload);
        if (note.parentNode) note.parentNode.removeChild(note);
        UI.toast(t('admin.published'), 'ok', 5000);
        var merged = describeMerge(result.report);
        if (merged) UI.toast('While publishing, I ' + merged + '.', null, 9000);
        App.rerender();
      })
      .catch(function (err) {
        if (note.parentNode) note.parentNode.removeChild(note);
        UI.toast(err.message || 'Publishing failed.', 'error', 11000);
        if (err.network) {
          // Nothing was lost — say so, and offer the route that needs no API.
          UI.toast('Your writing is safe on this device. Settings → Publish also lets you ' +
                   'download the file and upload it to GitHub by hand.', null, 11000);
        }
        // Kept on screen until a publish succeeds; see Views.adminNotices.
        Store.recordPublishFailure({ message: err.message, kind: failureKind(err) });
        App.rerender();
        console.error('[publish]', err);
      })
      .then(function () { inFlight = false; });
  }

  function failureKind(err) {
    if (err.network) return 'network';
    if (err.status === 401) return 'token';
    if (err.status === 403 || err.status === 404) return 'access';
    return 'other';
  }

  global.Publish = {
    publish: publish,
    replaceStrings: replaceStrings,
    fetchRemote: fetchRemote,
    decodeBase64Utf8: decodeBase64Utf8,
    contentFile: contentFile,
    downloadContentFile: downloadContentFile,
    test: test,
    guessTarget: guessTarget,
    toBase64: toBase64
  };
})(window);
