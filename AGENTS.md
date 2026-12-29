# AGENTS.md

Guidance for coding agents working in the **Grimer & Muk Archive** repository.

## Project

Static, multilingual fan gallery of every Grimer and Muk Pokémon card (plus Alolan forms), built from CardCorpus data and the original `Grimer_Muk_Multilingual_and_Variants.xlsx` spreadsheet. No framework, no bundler, no npm dependencies, no test suite.

- Live: https://grimer-muk-archive.netlify.app
- Repo: https://github.com/Wrexial/grimer-muk-archive
- Deployed from `main` via Netlify; publish dir is the repo root (`.`), no build command.

## Layout

| Path | Purpose |
| --- | --- |
| `index.html` | Single-page shell: header, nav, 5 views, modals. |
| `styles.css` | Hand-written CSS with dark/light theme via CSS custom properties. |
| `app.js` | Everything client-side: state, gallery, filters, modals, binder, All Pokémon, collection tracker, events. Wrapped in a single IIFE. |
| `data/*.json` | Generated datasets committed to git. Do not hand-edit; regenerate with the script. |
| `scripts/build_data.py` | Regenerates `data/` from CardCorpus API + the xlsx. Standard library only. |
| `Grimer_Muk_Multilingual_and_Variants.xlsx` | Source spreadsheet for checklist and guide tabs. |
| `netlify.toml` | Publish dir + cache/security headers. |
| `.cache/` | Ignored API cache used by `build_data.py`. |

## Commands

```bash
# Serve locally (required — fetch() fails on file://)
python -m http.server 8080

# Refresh generated data from CardCorpus + spreadsheet
python scripts/build_data.py

# Syntax check JS (no build tools available)
node --check app.js
```

There is no linter, formatter, or test runner. Verify changes by running the local server and checking the affected view in the browser (gallery, artwork modal, card modal, binder, All Pokémon, checklist, guide).

## Data pipeline (`scripts/build_data.py`)

- Requires Python 3.10+ (uses `X | None` type syntax).
- Caches raw CardCorpus responses in `.cache/cardcorpus/` (gitignored).
- Writes `data/cards.json`, `meta.json`, `checklist.json`, `pokemon.json`, `sets.json`.
- Checklist rows are matched to CardCorpus cards by name, set, number, plus a couple of hardcoded Japanese-only aliases. Unmatched rows print a `WARNING`; investigate those before committing.
- `data/` is committed so deploys don't call the API.

## Browser-side data

- Grimer/Muk: loads `data/cards.json`, `data/meta.json`, `data/checklist.json`, plus `data/pokemon.json` and `data/sets.json` indexes.
- All Pokémon tab: fetches live from `https://pokemon.cardcorpus.com/v1/` (`pokemon-cards/{catalog}/{dex}.json`, `sets/{catalog}/{set}.json`, `marketplaces/{set}.json`). Cached in memory Maps (`speciesDataCache`, `setFileCache`, `marketFileCache`); needs network.
- Images: `https://img.cardcorpus.com/s1/{width}/{id}.avif` (widths 240/480/960) via `imgUrl()` / `imageTag()`.
- Cardmarket links: paired product URL from CardCorpus marketplace data, else a prefilled search URL.

## Conventions

- **Vanilla JS only.** No modules/imports; keep `app.js` as one IIFE with `'use strict'`. Match existing style: 2-space indent, semicolons, single quotes, `const`/`async` functions declared inside the IIFE.
- **HTML safety.** Any dynamic string placed in `innerHTML` must go through `esc()` (or be a known-safe URL/id). Attribute values in templates use double quotes.
- **State.** All UI state lives in the single `state` object at the top of `app.js`; render functions read state and rewrite DOM. Global derived lookups (`cardsByKey`, `variantsByKey`, `artworkLookup`, `languagesByCode`, `artworks`, `sets`) are set in `init()`.
- **Views.** Valid views: `gallery`, `binder`, `species`, `checklist`, `guide`. `switchView()` coordinates URL + rendering; `renderCurrentView()` dispatches.
- **URL state.** Filters/view/modal state is synced to the query string via `readURL()` / `writeURL()`. If you add a user-visible filter or view state, wire it into both.
- **Persistence.** `localStorage` keys are versioned: `mukgallery.owned.v1`, `mukgallery.theme.v1`, `mukgallery.binder.v3`. Bump the version when changing saved shapes and keep import sanitizers (`isValidOwnedKey`, `sanitizeBinder*`) strict. Export/import is JSON.
- **Cache busting.** `index.html` references `styles.css?v=N` and `app.js?v=N`. Bump `N` when shipping CSS/JS changes so Netlify's `must-revalidate` cache serves the update.
- **Styling.** Use the existing CSS variables (`--surface`, `--primary`, `--accent`, etc.) rather than new hardcoded colours; ensure dark and light themes both work. Layout is mobile-first/responsive.
- **Accessibility.** Keep ARIA labels, dialog roles, focus handling (`lastFocused`, `showModal`/`hideModal`, `updateBodyModalState`), keyboard Escape handling, and `prefers-reduced-motion` behaviour intact.
- **Escape hatch.** Errors from missing data or offline CardCorpus should use the existing `showLoadError`, `toast`, and `renderCardModalError` helpers instead of `alert()`.
- **Attribution.** Card data is CC BY 4.0 from CardCorpus; keep the credit line and non-affiliation notice in the UI and README. Do not remove or hide artwork/data attribution.

## Pitfalls

- Opening `index.html` via `file://` intentionally shows an error; always test via HTTP.
- `README.md` has hardcoded counts (printings/variants/artworks/languages). If `build_data.py` changes the numbers, update README (and the `meta`-driven UI strings where relevant).
- `data/` files are large (a few MB total); avoid loading them into context unnecessarily and never commit `.cache/`.
- Binder pages are data-driven (`defaultBinderPages()` + sanitizers); changing the pocket schema needs matching updates to sanitize/import/export and the `STORAGE_BINDER` version.

## Auto-commit & push to GitHub

- After completing any task or change in this repo, automatically commit your work and push it to GitHub (`origin`, current branch, normally `main`).
- Before committing, run the relevant tests/build/lint checks (see above) and make sure they pass.
- Stage only the files you changed. Never commit ignored/generated output, `.env*` or secrets.
- Use a clear, concise commit message describing the change.
- If the push fails (credentials, network, rejected branch), leave the commit in place and report the failure so the user can resolve it.
