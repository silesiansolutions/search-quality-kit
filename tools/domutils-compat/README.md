# domutils compatibility module

`cheerio` 1.2.0 depends on `domutils` 3 and `parse5` 7, which have open denial-of-service advisories. The fixes exist only in `domutils` 4.1 and `parse5` 8.1.1. `domutils` 4 no longer exports `isTag`, which `css-select` 5 calls, so a plain npm override breaks every selector.

This module re-exports `domutils` 4.1.2 and adds `isTag` from `domhandler`. The `overrides` in the root `package.json` point `domutils` here. It affects this repository only: npm ignores the overrides of an installed package, and this directory is not published.

Remove it once a `cheerio` release depends on `domutils` 4. `tests/domutils-compat.test.ts` fails on that upgrade as a reminder. Delete this directory, the `domutils` dev dependency, the `css-what`, `domutils` and `parse5` overrides, and the test.
