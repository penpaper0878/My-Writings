/* Shared test bench: a GitHub Pages stand-in (pages_sim.py, must be running),
   a fake GitHub API holding the repository, and a fake raw file host. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

// Generated files (the deployed copy, the stand-in's state) live outside the
// repository; run.sh sets SITE_TESTS_WORK and starts the stand-ins there.
const HERE = process.env.SITE_TESTS_WORK || path.join(os.tmpdir(), 'writings-site-tests');
const PORT = 8840;
/* The site is served under its real name over HTTPS (pages_sim.py on 8443 with
   a test certificate; Chromium maps the name there), so everything that reads
   the address — the publish target, the offline cache — behaves as on GitHub. */
const ORIGIN = 'https://penpaper0878.github.io';
const SITE = ORIGIN + '/My-Writings/writings/';
const LAUNCH_ARGS = ['--no-sandbox', '--no-proxy-server', '--ignore-certificate-errors',
  '--host-resolver-rules=MAP penpaper0878.github.io:443 127.0.0.1:8443'];

async function launch(chromium) {
  const browser = await chromium.launch({ executablePath: EXE, args: LAUNCH_ARGS });
  const plain = browser.newContext.bind(browser);
  browser.newContext = opts => plain(Object.assign({ ignoreHTTPSErrors: true }, opts || {}));
  return browser;
}
const TREE = path.resolve(__dirname, '..', '..');   // the repository under test
const DEPLOYED = path.join(HERE, 'deployed');        // what "GitHub Pages" serves
const EXE = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
// The code that was live before the December 2026 fixes, to show the old
// behaviour the fixes cure. Skipped when a shallow clone does not have it.
const OLD_REV = process.env.OLD_REV || '4d7646ee1df6f0218d70c03a237b222bf55f343d';
function hasRevision(rev) {
  try { execSync(`git -C "${TREE}" cat-file -e ${rev}^{commit}`, { stdio: 'ignore' }); return true; } catch (e) { return false; }
}
const CONTENT = 'writings/data/content.json';

function setState(s) { fs.writeFileSync(path.join(HERE, 'state.json'), JSON.stringify(s)); }

/* Copy a tree (default: the working tree) to what Pages serves. */
function deploy(from) {
  execSync(`rm -rf "${DEPLOYED}" && mkdir -p "${DEPLOYED}" && cd "${from || TREE}" && ` +
           `tar --exclude=.git -cf - . | tar -xf - -C "${DEPLOYED}"`);
}
/* Deploy the code of a git revision of the working tree's repository. */
function deployRevision(rev) {
  execSync(`rm -rf "${DEPLOYED}" && mkdir -p "${DEPLOYED}" && ` +
           `git -C "${TREE}" archive ${rev} | tar -xf - -C "${DEPLOYED}"`);
}
function deployedWrite(rel, buf) {
  fs.mkdirSync(path.dirname(path.join(DEPLOYED, rel)), { recursive: true });
  fs.writeFileSync(path.join(DEPLOYED, rel), buf);
}

const blobSha = buf => crypto.createHash('sha1')
  .update(Buffer.concat([Buffer.from('blob ' + buf.length + '\0'), buf])).digest('hex');

class FakeGitHub {
  constructor(files) {
    this.files = new Map();             // repo path -> Buffer
    for (const [p, b] of Object.entries(files || {})) this.files.set(p, Buffer.from(b));
    this.commits = [];                  // { path, message }
    this.log = [];                      // 'METHOD path auth? accept'
    this.fail = null;                   // { status, match: RegExp, count, message }
    this.down = false;                  // every API call fails at the network
    this.lag = 0;                       // after each commit, this many reads of content.json say 404
    this.lagLeft = 0;                   //   (GitHub catching up after a burst of commits)
    this.conflicts = 0;                 // this many content writes answer 409 first
  }
  static fromTree() {
    const files = {};
    files[CONTENT] = fs.readFileSync(path.join(TREE, CONTENT));
    const media = path.join(TREE, 'writings/data/media');
    if (fs.existsSync(media)) for (const f of fs.readdirSync(media)) {
      files['writings/data/media/' + f] = fs.readFileSync(path.join(media, f));
    }
    return new FakeGitHub(files);
  }
  content() { return JSON.parse(this.files.get(CONTENT).toString('utf8')); }
  setContent(obj) { this.files.set(CONTENT, Buffer.from(JSON.stringify(obj, null, 2) + '\n')); }
  puts(re) { return this.commits.filter(c => !re || re.test(c.path)); }

  async route(ctx) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*',
                   'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS', 'Access-Control-Expose-Headers': 'ETag' };
    const json = (route, status, body) => route.fulfill({ status, headers: Object.assign({ 'Content-Type': 'application/json' }, cors), body: JSON.stringify(body) });

    await ctx.route('https://api.github.com/**', async route => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const h = req.headers();
      this.log.push(`${method} ${url.pathname} ${h.authorization ? 'auth' : 'anon'} ${h.accept || ''}`);
      if (this.down) return route.abort('failed');
      if (this.fail && this.fail.count > 0 && this.fail.match.test(method + ' ' + url.pathname + ' ' + (h.authorization ? 'auth' : 'anon'))) {
        this.fail.count--;
        return json(route, this.fail.status, { message: this.fail.message || 'failed' });
      }
      const m = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
      if (!m) return json(route, 404, { message: 'Not Found' });
      const rest = m[3] || '';
      if (!rest) return json(route, 200, { full_name: m[1] + '/' + m[2], permissions: { push: true } });

      const blob = rest.match(/^\/git\/blobs\/([0-9a-f]+)$/);
      if (blob) {
        for (const buf of this.files.values()) if (blobSha(buf) === blob[1]) {
          return json(route, 200, { sha: blob[1], encoding: 'base64', content: buf.toString('base64') });
        }
        return json(route, 404, { message: 'Not Found' });
      }
      const c = rest.match(/^\/contents\/(.*)$/);
      if (!c) return json(route, 404, { message: 'Not Found' });
      const p = decodeURIComponent(c[1]).replace(/\/$/, '');

      if (method === 'GET') {
        if (p === CONTENT && this.lagLeft > 0) {
          this.lagLeft--;
          return json(route, 404, { message: 'Not Found' });
        }
        if (this.files.has(p)) {
          const buf = this.files.get(p);
          if (/raw/.test(h.accept || '')) {
            const etag = '"' + blobSha(buf) + '"';
            if (h['if-none-match'] === etag) return route.fulfill({ status: 304, headers: Object.assign({ ETag: etag }, cors), body: '' });
            return route.fulfill({ status: 200, headers: Object.assign({ 'Content-Type': 'application/vnd.github.raw', ETag: etag, 'Cache-Control': 'public, max-age=60' }, cors), body: buf });
          }
          const big = buf.length > 1024 * 1024;
          return json(route, 200, { type: 'file', name: path.basename(p), path: p, sha: blobSha(buf),
            size: buf.length, encoding: big ? 'none' : 'base64', content: big ? '' : buf.toString('base64') });
        }
        const kids = [...this.files.keys()].filter(k => path.dirname(k) === p);
        if (kids.length) return json(route, 200, kids.map(k => ({ type: 'file', name: path.basename(k), path: k, sha: blobSha(this.files.get(k)) })));
        return json(route, 404, { message: 'Not Found' });
      }
      if (method === 'PUT') {
        const body = JSON.parse(req.postData() || '{}');
        const exists = this.files.has(p);
        if (p === CONTENT && this.conflicts > 0) {
          this.conflicts--;
          return json(route, 409, { message: p + ' is at a newer commit' });
        }
        if (exists && !body.sha) {
          this.refused = (this.refused || 0) + 1;
          return json(route, 422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' });
        }
        if (exists && body.sha !== blobSha(this.files.get(p))) return json(route, 409, { message: p + ' does not match ' + body.sha });
        const buf = Buffer.from(body.content, 'base64');
        this.files.set(p, buf);
        this.commits.push({ path: p, message: body.message });
        this.lagLeft = this.lag;
        return json(route, exists ? 200 : 201, { content: { path: p, sha: blobSha(buf) }, commit: { sha: crypto.randomBytes(20).toString('hex') } });
      }
      return json(route, 405, { message: 'Method not allowed' });
    });

    await ctx.route('https://raw.githubusercontent.com/**', route => {
      const u = new URL(route.request().url());
      const parts = u.pathname.split('/').slice(1).map(decodeURIComponent);   // owner, repo, branch, ...path
      this.log.push('RAW ' + parts.slice(3).join('/'));
      const buf = this.files.get(parts.slice(3).join('/'));
      if (!buf) return route.fulfill({ status: 404, headers: cors, body: '404: Not Found' });
      const type = /\.png$/.test(u.pathname) ? 'image/png' : /\.jpe?g$/.test(u.pathname) ? 'image/jpeg' : 'text/plain';
      return route.fulfill({ status: 200, headers: Object.assign({ 'Content-Type': type }, cors), body: buf });
    });
  }
}

/* Fonts are not under test, and this sandbox cannot reach them. */
async function quiet(ctx) {
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
}

function errorsOf(page) {
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));
  page.on('console', m => {
    // '[publish]' is the app's own log of a publish that failed on purpose in a test.
    if (m.type() === 'error' && !/fonts\.g|ERR_FAILED|ERR_ABORTED|status of 40[0-9]|status of 5|^\[publish\]/.test(m.text())) errors.push('CONSOLE ' + m.text());
  });
  return errors;
}

let failures = 0;
function check(name, ok, detail) {
  if (!ok) failures++;
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (detail !== undefined ? '  — ' + detail : ''));
  return ok;
}
function summary() {
  console.log(failures ? '\n' + failures + ' FAILED' : '\nall passed');
  return failures;
}

async function loaded(page) {
  await page.waitForFunction(() => window.Store && Store.state.data && (Store.entries().length > 0 || Store.state.loadFailed), null, { timeout: 30000 });
}

/* Content one step newer than the repository's: one more poem. */
function withNewPoem(data, title, at) {
  const copy = JSON.parse(JSON.stringify(data));
  const stamp = at || new Date(Date.now() + 1000).toISOString();
  copy.entries.unshift({ id: 'e_new' + crypto.randomBytes(3).toString('hex'), type: 'poem', lang: 'gu',
    title, body: title + '\nબીજી પંક્તિ', date: stamp.slice(0, 10), updatedAt: stamp,
    tags: [], collections: [], draft: false, pinned: false });
  copy.updatedAt = stamp;
  return copy;
}

const ADMIN = { 'pp.admin.v1': JSON.stringify({ unlocked: true, token: 'ghp_' + 'x'.repeat(36) }) };
async function asAdmin(page) {
  await page.addInitScript(ls => { for (const k in ls) if (!localStorage.getItem(k)) localStorage.setItem(k, ls[k]); }, ADMIN);
}

module.exports = { HERE, PORT, ORIGIN, SITE, TREE, DEPLOYED, EXE, CONTENT, OLD_REV, hasRevision, launch, setState, deploy, deployRevision,
  deployedWrite, FakeGitHub, quiet, errorsOf, check, summary, loaded, withNewPoem, asAdmin, blobSha };
