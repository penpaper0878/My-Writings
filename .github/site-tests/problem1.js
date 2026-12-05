/* Problem 1: "it updates on my PC, but my phone shows the old page and old
   content". Three causes, each reproduced and checked:
     a. slow mobile data: the old offline cache gave up after 4 s and showed
        the copy saved on the previous visit;
     b. GitHub Pages rebuilds 1–10 minutes after a publish;
     c. GitHub stops serving the site altogether (problem 2) — a returning
        reader should still get the writing. */
const { chromium } = require('playwright-core');
const fs = require('fs');
const H = require('./harness');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const titles = page => page.evaluate(() => Store.entries().map(e => e.title));
const deployedContent = () => JSON.parse(fs.readFileSync(H.DEPLOYED + '/' + H.CONTENT, 'utf8'));

async function slowPhone(browser, label, deployCode) {
  H.setState({ projectDown: false });
  deployCode();
  const gh = H.FakeGitHub.fromTree();
  gh.down = true;                         // isolate the offline cache: no other way to fresh writing
  const ctx = await browser.newContext();
  await H.quiet(ctx); await gh.route(ctx);
  const page = await ctx.newPage();
  const errors = H.errorsOf(page);
  await page.goto(H.SITE); await H.loaded(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 });
  await page.reload(); await H.loaded(page);      // this visit leaves the content in the cache
  await sleep(800);

  // The author publishes a new poem and GitHub Pages has deployed it.
  deployedWriteContent(H.withNewPoem(deployedContent(), 'નવી કવિતા'));
  // The phone is on weak mobile data: the content file takes 6 seconds.
  H.setState({ projectDown: false, slowContentMs: 6000 });
  const t0 = Date.now();
  await page.reload();
  await H.loaded(page);
  await sleep(1500);
  const shown = await titles(page);
  const ms = Date.now() - t0;
  const notice = await page.evaluate(() => !!(Store.state.contentFromDevice));
  H.setState({ projectDown: false });
  await ctx.close();
  return { label, newest: shown.includes('નવી કવિતા'), ms, notice, errors };
}

function deployedWriteContent(obj) {
  H.deployedWrite(H.CONTENT, JSON.stringify(obj, null, 2) + '\n');
}

(async () => {
  const browser = await H.launch(chromium);

  console.log('\na. Phone on slow mobile data, after the author published a new poem');
  if (H.hasRevision(H.OLD_REV)) {
    const before = await slowPhone(browser, 'code before the fix', () => H.deployRevision(H.OLD_REV));
    H.check('reproduced: the code before the fix shows the OLD writing on slow data', !before.newest,
            `newest shown=${before.newest} after ${before.ms} ms`);
  } else {
    console.log('  (skipped the before-the-fix comparison: this clone does not have ' + H.OLD_REV.slice(0, 7) + ')');
  }
  const after = await slowPhone(browser, 'this fix', () => H.deploy());
  H.check('with the fix the phone shows the NEW poem', after.newest, `after ${after.ms} ms`);
  H.check('and does not claim to be a saved copy', !after.notice);
  H.check('no page errors', !after.errors.length, after.errors.join(' | '));

  console.log('\nb. GitHub Pages has not rebuilt yet, but the publish is in the repository');
  {
    H.setState({ projectDown: false });
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    gh.setContent(H.withNewPoem(gh.content(), 'સવારની કવિતા'));
    gh.rawDelay = 1500;                   // time to see the first paint before the newer copy
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await H.quiet(ctx); await gh.route(ctx);
    const page = await ctx.newPage();
    const errors = H.errorsOf(page);
    const t0 = Date.now();
    await page.goto(H.SITE); await H.loaded(page);
    const firstPaint = await titles(page);
    const ok = await page.waitForFunction(() => Store.entries().some(e => e.title === 'સવારની કવિતા'), null, { timeout: 10000 })
      .then(() => true, () => false);
    H.check('page first shows what GitHub Pages serves', !firstPaint.includes('સવારની કવિતા'));
    H.check('then the new poem appears by itself', ok, (Date.now() - t0) + ' ms after opening');
    H.check('and it is on screen, not just in memory',
      await page.evaluate(() => document.body.innerText.includes('સવારની કવિતા')));
    H.check('the reader is told', await page.evaluate(() => document.body.innerText.includes('Updated with the newest writing')));
    const asked = gh.log.filter(l => l.includes('/contents/writings/data/content.json'));
    H.check('asked GitHub without any token, for the raw file', asked.length === 1 && / anon .*raw/.test(asked[0]), asked.join(' | '));
    H.check('no page errors', !errors.length, errors.join(' | '));

    // Coming back to the tab a minute later asks again; inside a minute it does not.
    gh.setContent(H.withNewPoem(gh.content(), 'સાંજની કવિતા'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await sleep(1200);
    H.check('no second question within a minute', gh.log.filter(l => l.includes('content.json')).length === 1);
    await page.evaluate(() => Store.checkForNewer(true));
    H.check('a later check brings the next poem too', (await titles(page)).includes('સાંજની કવિતા'));
    await ctx.close();
  }

  console.log('\nb2. GitHub refuses (rate limit) — the page quietly keeps what Pages served');
  {
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    gh.fail = { status: 403, match: / anon/, count: 99, message: 'API rate limit exceeded' };
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await H.quiet(ctx); await gh.route(ctx);
    const page = await ctx.newPage();
    const errors = H.errorsOf(page);
    await page.goto(H.SITE); await H.loaded(page); await sleep(1500);
    await page.evaluate(() => Store.checkForNewer(true));
    H.check('site shown normally', (await titles(page)).length === 9);
    H.check('stops asking after being refused', gh.log.length === 1, gh.log.length + ' API calls');
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  console.log('\nc. GitHub stops serving the site (the 404 you saw)');
  {
    H.setState({ projectDown: false });
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    const ctx = await browser.newContext();
    await H.quiet(ctx); await gh.route(ctx);
    const page = await ctx.newPage();
    const errors = H.errorsOf(page);
    await page.goto(H.SITE); await H.loaded(page);
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 });
    await page.reload(); await H.loaded(page); await sleep(800);

    H.setState({ projectDown: true });
    gh.setContent(H.withNewPoem(gh.content(), 'અંધારામાં પણ'));   // published during the outage
    await page.reload();
    await H.loaded(page);
    const title = await page.title();
    H.check('a returning reader still gets the site, not GitHub\'s 404', !/Site not found/.test(title) && (await titles(page)).length >= 9, title);
    const ok = await page.waitForFunction(() => Store.entries().some(e => e.title === 'અંધારામાં પણ'), null, { timeout: 10000 }).then(() => true, () => false);
    H.check('and even the poem published during the outage', ok);
    H.check('no "saved copy" warning once the newest writing is in', !(await page.evaluate(() => Store.state.contentFromDevice)));

    gh.down = true;                                     // now GitHub's API is unreachable too
    await page.reload(); await H.loaded(page); await sleep(1000);
    H.check('with nothing reachable, the saved copy is shown…', (await titles(page)).length >= 9);
    H.check('…and the reader is told it is a saved copy',
      await page.evaluate(() => document.body.innerText.includes('copy saved on this device')));
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();

    const fresh = await browser.newContext();
    const p2 = await fresh.newPage();
    await p2.goto(H.SITE);
    H.check('(a first-time visitor during the outage gets GitHub\'s 404 — the watchdog restarts the site)',
      /There isn't a GitHub Pages site here/.test(await p2.content()));
    await fresh.close();
    H.setState({ projectDown: false });
  }

  await browser.close();
  process.exit(H.summary() ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
