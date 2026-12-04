/* Publishing: photos as their own files, failures that stay on screen,
   complete backups, the migrated content, the data-safety rules from October
   (must still hold), the editor, and the upgrade from the code live today. */
const { chromium } = require('playwright-core');
const fs = require('fs');
const crypto = require('crypto');
const H = require('./harness');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const titles = page => page.evaluate(() => Store.entries().map(e => e.title));

async function adminPage(browser, gh, opts) {
  const ctx = await browser.newContext(Object.assign({ serviceWorkers: 'block', acceptDownloads: true }, opts || {}));
  await H.quiet(ctx); await gh.route(ctx);
  const page = await ctx.newPage();
  const errors = H.errorsOf(page);
  await H.asAdmin(page);
  return { ctx, page, errors };
}

const jpeg = page => page.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 80; c.height = 60;
  const g = c.getContext('2d'); g.fillStyle = '#b4763c'; g.fillRect(0, 0, 80, 60);
  g.fillStyle = '#fff'; g.fillText('photo', 18, 34);
  return c.toDataURL('image/jpeg', 0.85);
});

(async () => {
  const browser = await H.launch(chromium);
  H.setState({ projectDown: false });

  console.log('\n1. Publishing a poem with a new photo');
  let photoRef, photoBuf;
  {
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    const { ctx, page, errors } = await adminPage(browser, gh);
    await page.goto(H.SITE); await H.loaded(page);
    const uri = await jpeg(page);
    await page.evaluate(uri => {
      Store.addEntry({ type: 'poem', lang: 'gu', title: 'ફોટો સાથે', body: 'એક પંક્તિ',
        style: Object.assign(Store.clone(Store.DEFAULT_STYLE), { bgType: 'image', bgImage: uri }) });
      Store.addCollection({ name: 'ફોટા', cover: uri });          // the same photo twice
    }, uri);
    await page.evaluate(() => Publish.publish());
    await page.waitForFunction(() => !Store.state.dirty, null, { timeout: 15000 });

    const order = gh.commits.map(c => c.path);
    H.check('one photo upload, then the content', order.length === 2 && /^writings\/data\/media\/[0-9a-f]{40}\.jpg$/.test(order[0]) && order[1] === H.CONTENT, order.join(' → '));
    photoBuf = Buffer.from(uri.split(',')[1], 'base64');
    const name = crypto.createHash('sha1').update(photoBuf).digest('hex') + '.jpg';
    photoRef = './data/media/' + name;
    H.check('the photo file is named by its own fingerprint', order[0] === 'writings/data/media/' + name);
    H.check('and holds exactly the photo', gh.files.get(order[0]).equals(photoBuf));
    const text = gh.files.get(H.CONTENT).toString('utf8');
    H.check('content.json holds no photo data', !text.includes('data:image'), text.length + ' bytes');
    H.check('it names the file instead, in both places', text.split(photoRef).length - 1 === 2);
    H.check('nine pieces + the new one, nothing lost', gh.content().entries.length === 10);

    await sleep(600);
    H.check('until GitHub Pages has it, the photo comes from GitHub\'s raw host',
      (await page.evaluate(ref => Theme.safeImageUrl(ref), photoRef)).startsWith('https://raw.githubusercontent.com/penpaper0878/My-Writings/main/writings/data/media/'));
    H.check('and the browser really fetched it there', gh.log.some(l => l === 'RAW writings/data/media/' + name));

    // Publish again without a new photo: no second upload.
    await page.evaluate(() => { const e = Store.entries()[0]; Store.updateEntry(e.id, { body: e.body + '\nબીજી' }); });
    await page.evaluate(() => Publish.publish());
    await page.waitForFunction(() => !Store.state.dirty, null, { timeout: 15000 });
    H.check('publishing again uploads no photo', gh.commits.length === 3 && gh.commits[2].path === H.CONTENT, gh.commits.map(c => c.path.split('/').pop()).join(', '));
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();

    // GitHub Pages deploys: the photo is now served by the site itself.
    H.deployedWrite('writings/data/media/' + name, photoBuf);
    H.deployedWrite(H.CONTENT, gh.files.get(H.CONTENT));
    const reader = await browser.newContext({ serviceWorkers: 'block' });
    await H.quiet(reader); const gh2 = H.FakeGitHub.fromTree(); gh2.files = new Map(gh.files); await gh2.route(reader);
    const rp = await reader.newPage();
    await rp.goto(H.SITE); await H.loaded(rp); await sleep(800);
    H.check('after the deploy, readers get the photo from the site', await rp.evaluate(ref => Theme.safeImageUrl(ref), photoRef) === photoRef);
    H.check('nothing fetched from the raw host', !gh2.log.some(l => l.startsWith('RAW')));
    await reader.close();
  }

  console.log('\n2. A failed publish stays on screen until one succeeds');
  {
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    gh.fail = { status: 401, match: / auth$/, count: 999, message: 'Bad credentials' };
    const { ctx, page, errors } = await adminPage(browser, gh);
    await page.goto(H.SITE); await H.loaded(page);
    await page.evaluate(() => Store.addEntry({ type: 'poem', lang: 'gu', title: 'અટકેલી', body: 'પંક્તિ' }));
    await page.evaluate(() => Publish.publish());
    await page.waitForFunction(() => !!Store.state.publishFailure, null, { timeout: 15000 });
    const text = () => page.evaluate(() => document.body.innerText);
    H.check('says the publish did not go through', (await text()).includes('did not go through'));
    H.check('names the likely cause (expired token)', (await text()).includes('expired'));
    H.check('offers "Fix publishing"', await page.locator('.notice >> text=Fix publishing').count() === 1);
    await page.reload(); await H.loaded(page);
    H.check('still there after a reload', (await text()).includes('did not go through'));
    H.check('the writing is still on this device', (await titles(page)).includes('અટકેલી'));
    gh.fail = null;                                   // a new token was pasted
    await page.locator('.notice >> text=Publish again').click();
    await page.waitForFunction(() => !Store.state.publishFailure && !Store.state.dirty, null, { timeout: 15000 });
    H.check('a successful publish clears it', !(await text()).includes('did not go through'));
    H.check('and the writing is in the repository', gh.content().entries.some(e => e.title === 'અટકેલી'));
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  console.log('\n3. Backups keep their photos inside');
  {
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    const { ctx, page, errors } = await adminPage(browser, gh);
    await page.goto(H.SITE); await H.loaded(page);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => Share.exportAll())]);
    const backup = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    const text = JSON.stringify(backup);
    H.check('no links to photo files left in the backup', !text.includes('./data/media/'));
    H.check('the author\'s picture is inside', /^data:image\/jpeg;base64,/.test(backup.site.avatar));
    const media = H.TREE + '/writings/data/media/';
    const same = fs.readdirSync(media).every(f => text.includes(fs.readFileSync(media + f).toString('base64')));
    H.check('every photo inside, byte for byte', same);
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  console.log('\n4. Your migrated site shows all three photos');
  {
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await H.quiet(ctx); await gh.route(ctx);
    const page = await ctx.newPage();
    const errors = H.errorsOf(page);
    const media = [];
    page.on('response', r => { if (r.url().includes('/data/media/')) media.push(r.status()); });
    await page.goto(H.SITE); await H.loaded(page);
    await page.waitForLoadState('networkidle');
    H.check('the author\'s picture loads', await page.evaluate(() => [...document.querySelectorAll('img')].some(i => /data\/media/.test(i.src) && i.naturalWidth > 0)));
    const bgs = await page.evaluate(() => [...document.querySelectorAll('*')].filter(n => /data\/media/.test(n.style.backgroundImage || '')).length);
    H.check('both poem backgrounds are painted', bgs >= 2, bgs + ' elements');
    H.check('every photo request succeeded', media.length >= 3 && media.every(s => s === 200), media.join(','));
    H.check('none came from the raw host', !gh.log.some(l => l.startsWith('RAW')));
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  console.log('\n5. Data safety (October\'s rules still hold)');
  {
    H.deploy();
    // a. Nothing loads at all: no empty site, no publish.
    let gh = H.FakeGitHub.fromTree(); gh.down = true;
    let a = await adminPage(browser, gh);
    await a.ctx.route(H.SITE + 'data/content.json*', r => r.abort('failed'));
    await a.page.goto(H.SITE); await H.loaded(a.page); await sleep(500);
    H.check('nothing loads: "could not be loaded" screen, not an empty site', await a.page.locator('.load-failed').count() === 1);
    await a.page.evaluate(() => Publish.publish()); await sleep(800);
    H.check('and publishing refuses', gh.commits.length === 0);
    await a.ctx.close();

    // a2. The site's copy fails, GitHub's API answers: the writing still shows.
    gh = H.FakeGitHub.fromTree();
    a = await adminPage(browser, gh);
    await a.ctx.route(H.SITE + 'data/content.json*', r => r.abort('failed'));
    await a.page.goto(H.SITE);
    const ok = await a.page.waitForFunction(() => window.Store && Store.entries().length === 9, null, { timeout: 15000 }).then(() => true, () => false);
    H.check('site file unreachable, repository reachable: writing shown', ok);
    H.check('no "could not be loaded" screen left', await a.page.locator('.load-failed').count() === 0);
    await a.ctx.close();

    // b. The October damage: a nearly empty draft published over the real site.
    gh = H.FakeGitHub.fromTree();
    a = await adminPage(browser, gh);
    const draft = { version: 1, site: { name: 'My Writings' }, entries: [{ id: 'e_lonely', type: 'poem', lang: 'gu', title: 'સફર', body: 'એક', updatedAt: new Date().toISOString() }],
      collections: [], admin: { passSalt: '', passHash: '' }, publish: {} };
    await a.page.addInitScript(d => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('pp.draft.v1', JSON.stringify(d)); sessionStorage.setItem('seeded', '1'); } }, draft);
    await a.ctx.route(H.SITE + 'data/content.json*', r => r.abort('failed'));
    gh.down = true;
    await a.page.goto(H.SITE); await H.loaded(a.page);
    gh.down = false;
    await a.page.evaluate(() => { const p = Store.state.data.publish; p.owner = 'penpaper0878'; p.repo = 'My-Writings'; });
    await a.page.evaluate(() => Publish.publish());
    await a.page.waitForFunction(() => !Store.state.dirty || Store.state.publishFailure, null, { timeout: 15000 });
    const live = gh.content();
    H.check('all 9 live pieces survive, plus the new one', live.entries.length === 10, live.entries.length + ' pieces');
    H.check('site name kept', live.site.name === 'Versify', live.site.name);
    H.check('passphrase kept', !!live.admin.passHash);
    await a.ctx.close();

    // c. Deleting on purpose still deletes.
    gh = H.FakeGitHub.fromTree();
    a = await adminPage(browser, gh);
    await a.page.goto(H.SITE); await H.loaded(a.page);
    const gone = await a.page.evaluate(() => { const id = Store.entries()[3].id; Store.removeEntry(id); return id; });
    await a.page.evaluate(() => Publish.publish());
    await a.page.waitForFunction(() => !Store.state.dirty, null, { timeout: 15000 });
    H.check('a deleted piece is gone, the other 8 stay', gh.content().entries.length === 8 && !gh.content().entries.some(e => e.id === gone));
    await a.ctx.close();

    // d. Another device published while this one was editing.
    gh = H.FakeGitHub.fromTree();
    a = await adminPage(browser, gh);
    await a.page.goto(H.SITE); await H.loaded(a.page);
    await a.page.evaluate(() => Store.addEntry({ type: 'poem', lang: 'hi', title: 'यहाँ', body: 'यहाँ लिखा' }));
    gh.setContent(H.withNewPoem(gh.content(), 'ફોનથી'));
    await a.page.evaluate(() => Publish.publish());
    await a.page.waitForFunction(() => !Store.state.dirty, null, { timeout: 15000 });
    const both = gh.content().entries.map(e => e.title);
    H.check('both new pieces kept', both.includes('यहाँ') && both.includes('ફોનથી') && both.length === 11, both.length + ' pieces');
    await a.ctx.close();

    // e. A draft on this computer, and the phone published something since: both on screen.
    gh = H.FakeGitHub.fromTree();
    a = await adminPage(browser, gh);
    await a.page.goto(H.SITE); await H.loaded(a.page);
    await a.page.evaluate(() => Store.addEntry({ type: 'poem', lang: 'gu', title: 'કમ્પ્યુટર પર', body: 'લખાણ' }));
    gh.setContent(H.withNewPoem(gh.content(), 'ફોન પરથી'));
    await a.page.evaluate(() => Store.checkForNewer(true));
    const t = await titles(a.page);
    H.check('the computer\'s draft and the phone\'s poem are both there', t.includes('કમ્પ્યુટર પર') && t.includes('ફોન પરથી'), t.length + ' pieces');
    H.check('and the draft is still marked unpublished', await a.page.evaluate(() => Store.state.dirty));
    H.check('no page errors', !a.errors.length, a.errors.join(' | '));
    await a.ctx.close();
  }

  console.log('\n6. Writing in the editor');
  {
    H.deploy();
    const gh = H.FakeGitHub.fromTree();
    const { ctx, page, errors } = await adminPage(browser, gh);
    await page.goto(H.SITE); await H.loaded(page);
    await page.evaluate(() => Editor.openEntryEditor(null));
    await page.fill('input[placeholder^="Title"]', 'સાંજ');
    await page.fill('textarea[placeholder^="Write here"]', 'સાંજ પડી\nદીવા થયા');
    await page.click('button:has-text("Save on this device")');
    await sleep(500);
    const text = () => page.evaluate(() => document.body.innerText);
    H.check('"Save on this device" says where the writing is', (await text()).includes('Saved on this device'));
    H.check('the page says readers cannot see it yet', (await text()).includes('only on this device'));
    await page.click('.admin-bar button:has-text("Publish")');
    await page.waitForFunction(() => !Store.state.dirty, null, { timeout: 15000 });
    await sleep(300);
    H.check('after Publish that note is gone', !(await text()).includes('only on this device'));
    H.check('and the poem is in the repository', gh.content().entries.some(e => e.title === 'સાંજ'));
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  console.log('\n7. Upgrading from the version live before December 2026');
  if (!H.hasRevision(H.OLD_REV)) {
    console.log('  (skipped: this clone does not have ' + H.OLD_REV.slice(0, 7) + ')');
  } else {
    H.deployRevision(H.OLD_REV);
    const gh = H.FakeGitHub.fromTree();
    const ctx = await browser.newContext();
    await H.quiet(ctx); await gh.route(ctx);
    const page = await ctx.newPage();
    const errors = H.errorsOf(page);
    await page.goto(H.SITE); await H.loaded(page);
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 });
    await page.reload(); await H.loaded(page); await sleep(800);
    H.check('(the old code running)', await page.evaluate(() => typeof Store.checkForNewer === 'undefined'));
    H.deploy();                                         // the merge lands
    await page.reload();
    const upgraded = await page.waitForFunction(() => window.Store && typeof Store.checkForNewer === 'function' &&
      navigator.serviceWorker.controller && /sw\.js/.test(navigator.serviceWorker.controller.scriptURL), null, { timeout: 30000 }).then(() => true, () => false);
    await sleep(3000);
    H.check('one refresh runs the new code', upgraded);
    const caches = await page.evaluate(() => caches.keys());
    H.check('old offline copy cleared, new one in place', caches.includes('writings-v4') && !caches.includes('writings-v3'), caches.join(','));
    H.check('writing shown', (await page.evaluate(() => Store.entries().length)) === 9);
    H.check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  await browser.close();
  process.exit(H.summary() ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
