# Site tests

Browser tests for the writings site, run against a local stand-in for GitHub
Pages, so they can reproduce what is hard to catch on the real thing: a phone
on slow mobile data, GitHub Pages lagging behind a publish, and GitHub
dropping the site altogether.

```
.github/site-tests/run.sh             # all suites
.github/site-tests/run.sh publishing  # one suite
```

| Suite | Covers |
| --- | --- |
| `problem1.js` | slow mobile data gets the newest writing, not the saved copy; new writing reaches other devices before GitHub Pages rebuilds; returning readers keep the site through a GitHub outage |
| `publishing.js` | photos stored as files on publish; a failed publish stays on screen; backups keep their photos; the data-safety rules from October 2026; the editor; upgrading from the code live before December 2026 |
| `photo-burst.js` | the 4 December 2026 failure — 12 photo commits, then GitHub lagging — reproduced with that day's code ("sha wasn't supplied") and published with the fix; a content file that stays missing stops the publish instead of a blind write; a brand-new site's first publish |
| `home-mix.js` | Settings → Home page → *Mix on the All tab*: equal shares of poems, blogs and quotes on every page (6/9/12/15/18), alternating or grouped; a kind that runs out leaves its places to the others; pinned pieces lead; checked on the site's real content |
| `redirect.js` | the redirect site (`penpaper0878.github.io`, checked out next to this repository): old, bare and mistyped addresses reach the writings, and readers wait with an explanation while the writings are down |

`pages_sim.py` serves the site under its real name over HTTPS (Chromium maps
`penpaper0878.github.io` to it), from a deployed copy that tests change to
simulate a deploy; `harness.js` holds the fake GitHub API and raw host.

Needs node, npm, python3, openssl and Chromium (`CHROMIUM=/path`). Nothing in
`.github/` is published by GitHub Pages.
