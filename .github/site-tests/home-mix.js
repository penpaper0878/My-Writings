/* Settings → Home page → Mix on the "All" tab: every page before "See more"
   in equal shares of poems, blogs and quotes (9 → 3 + 3 + 3, 12 → 4 + 4 + 4,
   …). Checked on made-up lists, then on the site's real content. */
const { chromium } = require('playwright-core');
const H = require('./harness');

const KIND = { Poem: 'poem', Blog: 'blog', Quote: 'quote' };
const count = (types, t) => types.filter(x => x === t).length;

(async () => {
  const browser = await H.launch(chromium);
  H.setState({ projectDown: false });
  // A site like the author's on 5 December 2026: 29 poems, 6 blogs and 10
  // quotes, the quotes newest, 3 pinned, 12 to a page.
  const like = H.fixture().content;
  like.home.perPage = 12;
  like.entries = [];
  const add = (n, type, month, title) => { for (let i = 0; i < n; i++) {
    const day = String(28 - i % 28).padStart(2, '0');
    like.entries.push({ id: 'e_' + type + i, type, lang: 'gu', title: title + ' ' + (i + 1), body: title + ' ' + (i + 1),
      date: '2026-' + month + '-' + day, updatedAt: '2026-' + month + '-' + day + 'T10:00:00.000Z',
      pinned: false, draft: false, tags: [], collections: [] }); } };
  add(10, 'quote', '12', 'વિચાર'); add(6, 'blog', '11', 'લેખ'); add(29, 'poem', '10', 'કવિતા');
  like.entries[0].pinned = true; like.entries[16].pinned = true; like.entries[17].pinned = true;
  H.deploy();
  H.writeContent(H.DEPLOYED, like);
  const gh = H.FakeGitHub.fromTree();
  gh.setContent(like);
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await H.quiet(ctx); await gh.route(ctx);
  const page = await ctx.newPage();
  const errors = H.errorsOf(page);
  await H.asAdmin(page);
  await page.goto(H.SITE); await H.loaded(page); await page.waitForTimeout(800);

  console.log('\n1. The rule, on made-up lists');
  const r = await page.evaluate(() => {
    const make = (n, type, pinned) => Array.from({ length: n }, (_, i) => ({ id: type + i, type, pinned: !!(pinned && i < pinned) }));
    const interleaveByDate = lists => { const out = []; for (let i = 0; lists.some(l => l[i]); i++) lists.forEach(l => l[i] && out.push(l[i])); return out; };
    const many = [].concat(make(30, 'poem'), make(30, 'blog'), make(30, 'quote'));   // poems newest
    const types = l => l.map(e => e.type[0]).join('');
    const res = {};
    res.sizes = [6, 9, 12, 15, 18].map(n => {
      const first = Store.balance(many, n, 'alternate').slice(0, n);
      return [n, ['poem', 'blog', 'quote'].map(t => first.filter(e => e.type === t).length)];
    });
    res.alternate = types(Store.balance(many, 9, 'alternate').slice(0, 9));
    res.grouped = types(Store.balance(many, 9, 'grouped').slice(0, 9));
    res.page2 = types(Store.balance(many, 9, 'grouped').slice(9, 18));
    const real = interleaveByDate([make(29, 'poem'), make(6, 'blog'), make(10, 'quote')]);
    const out = Store.balance(real, 12, 'alternate');
    res.permutation = out.length === real.length && new Set(out).size === real.length && real.every(e => out.includes(e));
    res.realPages = [0, 1, 2, 3].map(p => { const s = out.slice(p * 12, p * 12 + 12); return [count2(s, 'poem'), count2(s, 'blog'), count2(s, 'quote')]; });
    function count2(s, t) { return s.filter(e => e.type === t).length; }
    const pinnedList = [].concat(make(10, 'poem', 2), make(10, 'blog'), make(10, 'quote', 1));
    const pinnedOut = Store.balance(pinnedList, 9, 'alternate');
    res.pinnedLead = pinnedOut.slice(0, 3).every(e => e.pinned);
    res.pinnedShares = ['poem', 'blog', 'quote'].map(t => pinnedOut.slice(0, 9).filter(e => e.type === t).length);
    const poemsOnly = make(10, 'poem');
    res.singleKind = Store.balance(poemsOnly, 9, 'alternate').every((e, i) => e === poemsOnly[i]);
    res.tiny = Store.balance(many, 2, 'alternate').length === 90;
    return res;
  });
  for (const [n, shares] of r.sizes) H.check(n + ' before "See more" → ' + shares.join(' + '), shares.every(s => s === n / 3));
  H.check('alternating: poem, blog, quote, …', r.alternate === 'pbqpbqpbq', r.alternate);
  H.check('grouped: the poems, then the blogs, then the quotes', r.grouped === 'pppbbbqqq', r.grouped);
  H.check('"See more" brings the next shares', r.page2 === 'pppbbbqqq', r.page2);
  H.check('every piece exactly once', r.permutation);
  H.check('your counts (29/6/10), 12 a page: first page 4 + 4 + 4', JSON.stringify(r.realPages[0]) === '[4,4,4]', JSON.stringify(r.realPages));
  H.check('blogs run short later: pages stay full', r.realPages.slice(0, 3).every(p => p[0] + p[1] + p[2] === 12));
  H.check('pinned pieces lead, inside their share', r.pinnedLead && JSON.stringify(r.pinnedShares) === '[3,3,3]', JSON.stringify(r.pinnedShares));
  H.check('only one kind: order unchanged', r.singleKind);
  H.check('even 2 to a page terminates with everything', r.tiny);

  console.log('\n2. A home page like yours (45 pieces: 29 poems, 6 blogs, 10 quotes; 12 per page)');
  const kinds = () => page.$$eval('#grid-host .card-kind', els => els.map(e => e.textContent.trim()));
  const before = (await kinds()).slice(0, 12).map(k => KIND[k]);
  H.check('today: the first page is ' + count(before, 'poem') + ' poems, ' + count(before, 'blog') + ' blogs, ' + count(before, 'quote') + ' quotes', true);

  // Turn it on the way the author will: Settings → Home page.
  await page.evaluate(() => Editor.openSettings('home'));
  await page.click('.opt:has-text("Equal mix, alternating")');
  await page.waitForTimeout(400);
  const hint = await page.textContent('.sheet .field:has-text("Mix on the") .field-hint');
  H.check('the setting explains the split', /4 poems, 4 blogs and 4 quotes/.test(hint), hint.slice(0, 60) + '…');
  await page.click('.sheet-close, [aria-label="Close"]').catch(() => page.keyboard.press('Escape'));
  await page.waitForTimeout(400);
  let shown = (await kinds()).map(k => KIND[k]);
  H.check('first page: 4 poems + 4 blogs + 4 quotes', shown.length === 12 && count(shown, 'poem') === 4 && count(shown, 'blog') === 4 && count(shown, 'quote') === 4,
    shown.length + ' cards: ' + count(shown, 'poem') + '/' + count(shown, 'blog') + '/' + count(shown, 'quote'));
  const pinnedFirst = await page.evaluate(() => {
    const mix = Store.balance(Store.select({}), 12, 'alternate');
    return mix.slice(0, 3).every(e => e.pinned);
  });
  H.check('the 3 pinned pieces lead it', pinnedFirst);
  for (let i = 0; i < 5 && await page.$('.more-btn .more-count'); i++) { await page.click('.more-btn'); await page.waitForTimeout(200); }
  shown = (await kinds()).map(k => KIND[k]);
  H.check('"See more" until the end shows all 45, each once', shown.length === 45);
  await page.evaluate(() => { Views.view.tab = 'poems'; Views.view.shown = 0; App.rerender(); });
  await page.waitForTimeout(300);
  H.check('the Poems tab is untouched: poems only', (await kinds()).every(k => KIND[k] === 'poem'));
  H.check('the setting is saved with the site (publish carries it)', await page.evaluate(() => Store.state.data.home.allMix === 'alternate' && Store.state.dirty));
  H.check('no page errors', !errors.length, errors.join(' | '));

  await browser.close();
  process.exit(H.summary() ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
