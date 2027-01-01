# Grimer & Muk Archive

**Live site:** https://grimer-muk-archive.netlify.app  
**GitHub repository:** https://github.com/Wrexial/grimer-muk-archive

A static, multilingual gallery of **every Grimer and Muk card** catalogued by [CardCorpus](https://www.cardcorpus.com/) — including Alolan forms and cards that show both forms. It turns the original `Grimer_Muk_Multilingual_and_Variants.xlsx` checklist into a shareable website with artwork, variants and a private collection tracker. An **All Pokémon** tab extends the same artwork-first gallery to any of the 1,025 catalogued species, loading that species' card data live from CardCorpus while the Grimer & Muk pages keep their prebuilt local dataset.

## What is on the site

- **499 unique card printings** across **14 languages**, with **792 variants** grouped into **55 artworks** (numbers come from CardCorpus at build time).
- **Artwork gallery** — one tile per artwork, grouped **Grimer first, then Muk**. The same art never repeats for each language; instead every tile shows the available language options (e.g. EN, JP, FR) as clickable chips, plus printing counts. Filters work on artworks: species, form, language availability, set/product, rarity, finish and owned status; sort by oldest/newest art, name, most printings or most languages.
- **Artwork detail view** — clicking a tile (or one of its language chips) opens all printings of that artwork, with a language switcher to focus on one language. Every printing card links into its full variant view.
- **Card detail view** — every variant with its own picture, finish/edition/stamp chips, CardCorpus "tell" for spotting it, distribution details, and checkboxes to track ownership per variant. Shows the same artwork in every printing/language, plus the selected variant's **Cardmarket price in euros** (trend price with low/average in the tooltip). A **Cardmarket ↗** link opens the paired Cardmarket product for the selected variant (from CardCorpus's marketplace pairings); printings that Cardmarket does not pair fall back to a prefilled Cardmarket search link.
- **All Pokémon** — a searchable, generation-filterable Pokédex of 1,025 species. Pick a Pokémon to open the same artwork-first gallery (tiles, language chips, filters, sorting, artwork modal, card variant modal and owned tracking) built on demand from CardCorpus: species card summaries are fetched live, grouped by painting, and set files are loaded only when you open a card. Each artwork tile also shows a **Cardmarket price range in euros** — the lowest to highest trend price across that artwork's printings that have a Cardmarket listing (with the price date in the tooltip). Species pages work alongside the prebuilt Grimer & Muk archive and share the same browser collection. Because this tab calls the CardCorpus API directly, it needs a network connection; unowned species pages hide themselves from the Grimer/Muk progress totals.
- **Story binder** — a ten-page 3×3 narrative binder (90 pockets) using **all 55 artworks** exactly once, plus 35 fluff inserts: 18 story notes and 17 supporting photo/card/language slots. Pages run from the cover and early-era pages through modern Grimer, GX/Tag Team Muk, Rocket Returns, The World Tour and a Full Circle finale. Page structures vary — cover collage, asymmetric layouts, dense art grids and a full-fluff finale — with Grimer and Muk at the core. Pockets can hold archive artwork with a chosen language printing, a story-note insert, or a supporting card/photo placeholder. Click a pocket to edit it, drag pockets to swap them (desktop), add/remove pages, rename pages, and export/import or reset the whole binder as JSON. Saved in the browser's `localStorage`.
- **Starter checklist** — updated to the artwork ruling: one row per artwork, Grimer first then Muk, with language chips, printings and collection progress. Same-art rows from the original 48-row spreadsheet are merged into one row (44 artworks); the remaining 11 artworks are included from CardCorpus. Original printing notes and Bulbapedia references are kept where present.
- **Guide & stats** — the spreadsheet's language census (compared with live CardCorpus counts), foil/stamp guide, read-me and source credits.
- **Collection tracker** — stored only in the browser's `localStorage`; export/import as JSON. No account, no backend.
- **Shareable URLs** — filters, view, open card and open artwork are reflected in the query string.

## Data and attribution

- Card data: [CardCorpus](https://www.cardcorpus.com/) open JSON API (`https://pokemon.cardcorpus.com/v1/`), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit: **“Card data from CardCorpus (cardcorpus.com)”**.
- Card artwork: served directly from CardCorpus's image mirror (`https://img.cardcorpus.com/s1/{width}/{id}.avif`, widths 240/480/960). Pokémon names and card pictures belong to their respective owners; the CC BY 4.0 licence covers the compiled data, not the artwork.
- The starter spreadsheet is kept in the repo as the source for the checklist and guide tabs.
- The All Pokémon tab fetches `pokemon-cards/{catalog}/{dex}.json` and (when you open a card) `sets/{catalog}/{set}.json` plus `marketplaces/{set}.json` from the same CardCorpus API at runtime. Cardmarket price data comes from `https://prices.cardcorpus.com/` in EUR: species tiles fetch sets via `sets.json`, and opening a card detail loads that set's latest price file. `data/pokemon.json` is the compact species index used by the picker and `data/sets.json` provides set labels and eras without extra requests.
- This is a fan-made project and is not affiliated with Nintendo, Creatures Inc., GAME FREAK inc. or The Pokémon Company.

## Run locally

Because the site fetches JSON files, open it through a local web server rather than double-clicking `index.html`:

```bash
python -m http.server 8080
# then open http://localhost:8080
```

No npm install or build step is required.

## Deploy to GitHub + Netlify

This project is pushed to GitHub and connected to Netlify for continuous deployment:

- Repository: https://github.com/Wrexial/grimer-muk-archive
- Live site: https://grimer-muk-archive.netlify.app
- Netlify project: https://app.netlify.com/projects/grimer-muk-archive

Every push to `main` auto-deploys. Netlify needs no build command and publishes the repo root `.` (set in `netlify.toml`).

To deploy manually from this folder instead:

```bash
netlify deploy --prod --dir=. --no-build
```

To create a fresh Netlify site from a copy of this folder:

1. Create a GitHub repository and push the folder.
2. In Netlify: **Add new site → Import an existing project → GitHub**, choose the repository.
3. Leave the build command empty and set **Publish directory** to `.` (the included `netlify.toml` already sets `publish = "."`).
4. Deploy. Netlify serves `index.html`, `styles.css`, `app.js` and the prebuilt `data/*.json` files directly.

## Refresh the CardCorpus data

The generated files in `data/` are committed, so a deploy does not need to call the API. To refresh them:

```bash
python scripts/build_data.py
```

The script uses only the Python standard library. It caches downloaded CardCorpus files under `.cache/cardcorpus/` (ignored by git) and writes `data/cards.json`, `data/meta.json`, `data/checklist.json`, `data/pokemon.json` (all-species index) and `data/sets.json` (all-set index). If you change the spreadsheet, run the script again; checklist rows are matched by card name, set, number and the two Japanese-only aliases in the script.

## Project layout

```
index.html                       single-page shell
styles.css                       hand-written theme + responsive styles
app.js                           gallery, filters, modals, collection tracker, live All Pokémon loader
favicon.svg                      slime mark
data/cards.json                  generated card + variant dataset
data/meta.json                   generated stats, languages, sets, artworks, guide sheets
data/checklist.json              generated starter checklist + matched card keys
data/pokemon.json                generated index of all 1,025 Pokémon species
data/sets.json                   generated index of CardCorpus sets/products
scripts/build_data.py            regenerates data/ from CardCorpus + the xlsx
Grimer_Muk_Multilingual_and_Variants.xlsx   original spreadsheet source
netlify.toml                     Netlify publish + headers config
```
