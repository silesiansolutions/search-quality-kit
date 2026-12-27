# domutils compatibility module

`cheerio` 1.2.0 depends on `domutils` 3 and `parse5` 7, which have open denial-of-service advisories. The fixes exist only in `domutils` 4.1 and `parse5` 8.1.1. `domutils` 4 no longer exports `isTag`, which `css-select` 5 and `cheerio-select` 2 call, so a plain npm override breaks selectors.

This module re-exports `domutils` 4.1.2 and adds `isTag` from `domhandler`. The `overrides` in the root `package.json` point `domutils` here. `css-select` and `cheerio-select` also require `css-what` 6, whose advisories are fixed only in 8.1.0. That override needs no module.

This affects the repository only: npm ignores the overrides of an installed package, and this directory is not published. `npm run smoke:packed` runs a two-page audit on the versions consumers get. Dependabot does not watch this directory, so a new `domutils` advisory means raising the pinned version in its `package.json` by hand, in both `version` and `dependencies`, then running `npm install`.

Remove the module once `npm audit` stays clean without it: `cheerio` and everything under it (`htmlparser2`, `cheerio-select`, `css-select`, the `parse5` adapters) must accept `domutils` 4.1, `parse5` 8.1.1 and `css-what` 8.1. `tests/domutils-compat.test.ts` fails when `cheerio` moves to `domutils` 4, which is the signal to try. Delete this directory, the `domutils` dev dependency, the `css-what`, `domutils` and `parse5` overrides, and the test, then run `npm install`.
