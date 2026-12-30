# Section links and share images

Scope note for three checks that read data the crawl already has, or one request away within the existing budget.

## Section links

A heading gets renamed, its generated id changes, and every link to the old id still answers 200. No status check notices. Static generators check this only for some links and only in their own build.

`internal-links.missing-section` compares the fragment with the ids of the target page. It needs no request: both pages are already in the crawl. A target outside the crawl is not checked, for the same reason canonical targets outside it are not.

It is a `local-heuristic`. The reason to report it is the reader who lands at the top of a long page, not a search requirement.

False positives come from ids added in the browser. The kit runs no JavaScript, so a target with less visible text than `rules.renderedHtml.minTextLength` is skipped. A page that delivers its text and adds only some ids later still needs a reviewed suppression.

One missing section of a target URL is one finding. A link in a footer would otherwise repeat on every page. Over HTTP, query variants of a page are separate targets, as in the rest of the crawl. The message carries no page count. The location is the first linking page by URL, so a new page that sorts earlier makes a baselined finding appear as new.

## Share images

`og:image` was checked for a production URL, never for existence. The `assets` check now covers it. A file that pages also render keeps its earlier kind, message and page count, so existing baselines keep matching.

The declared size and type are compared with the file header. Only declared values are compared: asking every site to add the properties would be advice, not a defect. Pages with the same declared and real value share one finding, so a wrong type in a template is reported once. Images of many different sizes under one declared size still give one finding per real size. The location is the first page by URL here too, so a new page that sorts earlier makes a baselined finding appear as new.

The size comes from the first bytes of the file: an HTTP crawl stops reading as soon as they hold it. It is read by a small parser for PNG, JPEG, GIF and WebP rather than an image dependency. AVIF and SVG are left out: an unknown format gives no finding.

## Severity and schemas

All codes are `warning`, following the policy since 0.10 that new codes stay out of the default error gate. There is no new config, so the contract schema does not change.

## Not in scope

- tags that point at a third-party image host: they are not requested. A redirect from the audited origin is followed, as for every other resource;
- a missing image answered with 200 and an HTML page: the same gap exists for all resources and needs one change for all of them;
- a minimum image size or aspect ratio: each platform has its own rules and changes them;
- duplicate ids: validity audits are a non-goal, and the first element with an id still receives the link.
