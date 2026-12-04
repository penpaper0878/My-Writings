/* The redirect site (penpaper0878.github.io): old, bare and mistyped
   addresses reach the writings — and while GitHub is not serving the
   writings, readers are told so instead of being sent to GitHub's 404. */
const { chromium } = require('playwright-core');
const fs = require('fs');
const H = require('./harness');
const ID = JSON.parse(fs.readFileSync(H.TREE + '/' + H.CONTENT, 'utf8')).entries[0].id;

async function page(browser, api) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await H.quiet(ctx);
  await H.FakeGitHub.fromTree().route(ctx);
  await ctx.route('https://api.github.com/repositories/1358372385', async r => {
    const a = api || {};
    if (a.fail) return r.abort('failed');
    if (a.delay) await new Promise(res => setTimeout(res, a.delay));
    return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ id: 1358372385, name: a.name || 'My-Writings', owner: { login: 'penpaper0878' } }) });
  });
  const p = await ctx.newPage();
  p.errors = H.errorsOf(p);
  return { ctx, p };
}
const at = p => p.url().replace(H.ORIGIN, '');

(async () => {
  const browser = await H.launch(chromium);
  H.setState({ projectDown: false, userSite: true });
  H.deploy();

  console.log('\n1. Every wrong address reaches the writings');
  for (const [from, want] of [
    ['/', '/My-Writings/writings/'],
    ['/instatements/writings/', '/My-Writings/writings/'],
    ['/instatements/writings/index.html?ref=wa#/e/' + ID, '/My-Writings/writings/index.html?ref=wa#/e/' + ID],
    ['/my-writings/writings/#/e/' + ID, '/My-Writings/writings/#/e/' + ID],
    ['/something/else', '/My-Writings/writings/'],
    ['/My-Writings/writing/x', '/My-Writings/writings/'],
    ['/My-Writings/writings/gone.html#/e/' + ID, '/My-Writings/writings/#/e/' + ID],
  ]) {
    const { ctx, p } = await page(browser);
    await p.goto(H.ORIGIN + from);
    await p.waitForURL(u => u.pathname.startsWith('/My-Writings/writings/'), { timeout: 8000 }).catch(() => {});
    await p.waitForTimeout(300);
    H.check(from.padEnd(52) + '→ ' + want, at(p) === want, at(p));
    await ctx.close();
  }

  console.log('\n2. GitHub not serving the writings: say so, keep checking, then go');
  {
    H.setState({ projectDown: true, userSite: true });
    const { ctx, p } = await page(browser);
    await p.clock.install();
    await p.goto(H.ORIGIN + '/instatements/writings/#/e/' + ID);
    await p.waitForFunction(() => /not serving the writings/.test(document.body.innerText), null, { timeout: 8000 }).catch(() => {});
    H.check('reader stays on a page that explains, not GitHub\'s 404', /not serving the writings/.test(await p.innerText('body')) && at(p).startsWith('/instatements/'), at(p));
    await p.clock.runFor(21000);
    await p.waitForTimeout(500);
    H.check('still waiting while it is down', at(p).startsWith('/instatements/'));
    H.setState({ projectDown: false, userSite: true });             // GitHub serves it again
    await p.clock.runFor(21000);
    await p.waitForURL(u => u.pathname.startsWith('/My-Writings/'), { timeout: 8000 }).catch(() => {});
    H.check('opens the writings — the same piece — once they are back', at(p) === '/My-Writings/writings/#/e/' + ID, at(p));
    H.check('no page errors', !p.errors.length, p.errors.join(' | '));
    await ctx.close();
  }

  console.log('\n3. GitHub slow, down, or the repository renamed again');
  for (const [label, api, want] of [
    ['name lookup fails → last known name', { fail: true }, '/My-Writings/writings/'],
    ['name lookup takes 10 s → last known name after 2.5 s', { delay: 10000 }, '/My-Writings/writings/'],
  ]) {
    const { ctx, p } = await page(browser, api);
    const t0 = Date.now();
    await p.goto(H.ORIGIN + '/instatements/writings/');
    await p.waitForURL(u => u.pathname.startsWith('/My-Writings/'), { timeout: 8000 }).catch(() => {});
    H.check(label, at(p) === want, at(p) + ' in ' + (Date.now() - t0) + ' ms');
    await ctx.close();
  }
  {
    // Renamed to "Poems": follows the new name. The stand-in has no "Poems"
    // site, so this also shows a missing destination waits instead of looping.
    const { ctx, p } = await page(browser, { name: 'Poems' });
    let loads = 0;
    p.on('framenavigated', f => { if (f === p.mainFrame()) loads++; });
    await p.goto(H.ORIGIN + '/instatements/writings/#/e/' + ID);
    await p.waitForTimeout(3000);
    H.check('checks the renamed site, does not loop', loads <= 2 && /not serving the writings/.test(await p.innerText('body')), loads + ' page loads');
    H.check('the link points at the new name', (await p.getAttribute('#go', 'href')) === '/Poems/writings/#/e/' + ID);
    await ctx.close();
  }

  await browser.close();
  process.exit(H.summary() ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
