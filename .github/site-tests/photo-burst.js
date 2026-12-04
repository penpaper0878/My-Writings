/* 4 December 2026: publishing 26 new pieces with 12 photos failed with
   "GitHub refused the commit: Invalid request. "sha" wasn't supplied."
   Twelve photo commits in a row left GitHub answering out of date: the
   content write met a conflict, the re-read said the file was missing, and
   the write went out without the file's version. Reproduced with the code of
   that day, then checked with the fix. */
const { chromium } = require('playwright-core');
const H = require('./harness');
const BEFORE = process.env.BURST_BEFORE_REV || '528fb647115c12d79a32e9efedf1cbded3d7b973';

async function admin(browser, gh) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await H.quiet(ctx); await gh.route(ctx);
  const page = await ctx.newPage();
  const errors = H.errorsOf(page);
  await H.asAdmin(page);
  return { ctx, page, errors };
}

/* The author's situation: 26 new pieces, 12 of them with a photo. */
async function writeTwentySix(page) {
  await page.evaluate(() => {
    for (let i = 0; i < 26; i++) {
      const style = Store.clone(Store.DEFAULT_STYLE);
      if (i < 12) {
        const c = document.createElement('canvas'); c.width = 60; c.height = 40;
        const g = c.getContext('2d'); g.fillStyle = 'hsl(' + (i * 29) + ',70%,45%)'; g.fillRect(0, 0, 60, 40);
        style.bgType = 'image'; style.bgImage = c.toDataURL('image/webp', 0.8);
      }
      Store.addEntry({ type: i % 3 ? 'blog' : 'poem', lang: 'gu', title: 'ભાગ ' + (i + 1),
        body: 'લખાણ ' + (i + 1), date: '2026-11-01', style });
    }
  });
}

async function publishAndWait(page) {
  await page.evaluate(() => Publish.publish());
  await page.waitForFunction(() => !Store.state.dirty || Store.state.publishFailure, null, { timeout: 120000 });
  return page.evaluate(() => ({ dirty: Store.state.dirty, fail: Store.state.publishFailure }));
}

(async () => {
  const browser = await H.launch(chromium);
  H.setState({ projectDown: false });

  console.log('\n1. Twelve photos, then GitHub lags (the 4 December failure)');
  if (H.hasRevision(BEFORE)) {
    H.deployRevision(BEFORE);
    const gh = H.FakeGitHub.fromTree();
    const { ctx, page } = await admin(browser, gh);
    await page.goto(H.SITE); await H.loaded(page); await page.waitForTimeout(800);
    await writeTwentySix(page);
    gh.lag = 2; gh.conflicts = 1;
    const r = await publishAndWait(page);
    H.check('reproduced with the code of that day: "sha wasn\'t supplied"', !!r.fail && /sha/.test(r.fail.message), r.fail && r.fail.message);
    H.check('and GitHub refused it, so the 9 live pieces were safe', gh.content().entries.length === 9);
    await ctx.close();
  } else {
    console.log('  (skipped the reproduction: this clone does not have ' + BEFORE.slice(0, 7) + ')');
  }

  H.deploy();
  {
    const gh = H.FakeGitHub.fromTree();
    const { ctx, page, errors } = await admin(browser, gh);
    await page.goto(H.SITE); await H.loaded(page); await page.waitForTimeout(800);
    await writeTwentySix(page);
    gh.lag = 2; gh.conflicts = 1;
    const t0 = Date.now();
    const r = await publishAndWait(page);
    H.check('with the fix the publish goes through', !r.dirty && !r.fail, ((Date.now() - t0) / 1000).toFixed(1) + ' s' + (r.fail ? ' — ' + r.fail.message : ''));
    const live = gh.content();
    H.check('all 35 pieces are live', live.entries.length === 35, live.entries.length + ' pieces');
    H.check('each of the 12 photos stored once', gh.puts(/\/media\//).length === 12, gh.puts(/\/media\//).length + ' photo commits');
    H.check('no photo data inside content.json', !gh.files.get(H.CONTENT).toString().includes('data:image'));
    H.check('every photo named in the content is in the repository',
      [...new Set(gh.files.get(H.CONTENT).toString().match(/\.\/data\/media\/[0-9a-f]{40}\.\w+/g) || [])]
        .every(ref => gh.files.has('writings/data/media/' + ref.split('/').pop())));
    H.check('never wrote without the file\'s version', !gh.refused, (gh.refused || 0) + ' refused writes');
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  console.log('\n2. The content file stays missing — stop, never write blind');
  {
    const gh = H.FakeGitHub.fromTree();
    const { ctx, page } = await admin(browser, gh);
    await page.goto(H.SITE); await H.loaded(page); await page.waitForTimeout(800);
    await page.evaluate(() => Store.addEntry({ type: 'poem', lang: 'gu', title: 'એકલી', body: 'પંક્તિ' }));
    gh.lagLeft = 999;
    const r = await publishAndWait(page);
    H.check('publish stops with a clear reason', !!r.fail && /could not find your content file/.test(r.fail.message), r.fail && r.fail.message);
    H.check('nothing written to the content file', gh.puts(/content\.json$/).length === 0 && !gh.refused);
    H.check('the writing is still on this device', r.dirty);
    await ctx.close();
  }

  console.log('\n3. A brand-new site: the first publish creates the content file');
  {
    const gh = H.FakeGitHub.fromTree();
    gh.files.delete(H.CONTENT);
    const { ctx, page } = await admin(browser, gh);
    const draft = { version: 1, site: { name: 'નવી સાઇટ' }, entries: [{ id: 'e_first', type: 'poem', lang: 'gu', title: 'પહેલી', body: 'શરૂઆત', updatedAt: new Date().toISOString() }],
      collections: [], admin: {}, publish: {} };
    await page.addInitScript(d => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('pp.draft.v1', JSON.stringify(d)); sessionStorage.setItem('seeded', '1'); } }, draft);
    await ctx.route(H.SITE + 'data/content.json*', r => r.fulfill({ status: 404, body: 'not found' }));
    await page.goto(H.SITE); await H.loaded(page); await page.waitForTimeout(800);
    const r = await publishAndWait(page);
    H.check('first publish succeeds', !r.dirty && !r.fail, r.fail && r.fail.message);
    H.check('and created the content file', gh.files.has(H.CONTENT) && gh.content().entries[0].title === 'પહેલી');
    await ctx.close();
  }

  await browser.close();
  process.exit(H.summary() ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
