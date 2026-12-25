# Grimer & Muk Archive

**Live site:** https://grimer-muk-archive.netlify.app  
**GitHub repository:** https://github.com/Wrexial/grimer-muk-archive

A static, multilingual gallery of **every Grimer and Muk card** catalogued by [CardCorpus](https://www.cardcorpus.com/) — including Alolan forms and cards that show both forms. It turns the original `Grimer_Muk_Multilingual_and_Variants.xlsx` checklist into a shareable website with artwork, variants and a private collection tracker.

## What is on the site

- **499 unique card printings** across **14 languages**, with **792 variants** and **55 artworks** (numbers come from CardCorpus at build time).
- **Cards gallery** — search and filter by Pokémon, form, language, set/product, rarity, finish and owned status; sort by date, name, set or variant count; lazy-loaded artwork from `img.cardcorpus.com`.
- **Card detail view** — every variant with its own picture, finish/edition/stamp chips, CardCorpus "tell" for spotting it, distribution details, and checkboxes to track ownership per variant. Shows the same artwork in every printing/language.
- **Artworks view** — 55 paintings grouped together, opening into every printing that uses each artwork.
- **Starter checklist** — all 48 rows from the original spreadsheet, matched 48/48 to CardCorpus cards, with the original printing notes and links into the full card view. Checkboxes mirror the collection tracker.
- **Guide & stats** — the spreadsheet's language census (compared with live CardCorpus counts), foil/stamp guide, read-me and source credits.
- **Collection tracker** — stored only in the browser's `localStorage`; export/import as JSON. No account, no backend.
- **Shareable URLs** — filters, view, open card and open artwork are reflected in the query string.

## Data and attribution

- Card data: [CardCorpus](https://www.cardcorpus.com/) open JSON API (`https://pokemon.cardcorpus.com/v1/`), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit: **“Card data from CardCorpus (cardcorpus.com)”**.
- Card artwork: served directly from CardCorpus's image mirror (`https://img.cardcorpus.com/s1/{width}/{id}.avif`, widths 240/480/960). Pokémon names and card pictures belong to their respective owners; the CC BY 4.0 licence covers the compiled data, not the artwork.
- The starter spreadsheet is kept in the repo as the source for the checklist and guide tabs.
- This is a fan-made project and is not affiliated with Nintendo, Creatures Inc., GAME FREAK inc. or The Pokémon Company.

## Run locally

Because the site fetches JSON files, open it through a local web server rather than double-clicking `index.html`:

```bash
python -m http.server 8080
# then open http://localhost:8080
```

No npm install or build step is required.

## Deploy to GitHub + Netlify

This project is already pushed to GitHub and deployed to Netlify manually from the local folder:

- Repository: https://github.com/Wrexial/grimer-muk-archive
- Live site: https://grimer-muk-archive.netlify.app
- Netlify project: https://app.netlify.com/projects/grimer-muk-archive

To make every GitHub push auto-deploy, open the Netlify project → **Site configuration → Build & deploy → Link repository**, choose the GitHub repository, leave the build command empty and confirm publish directory `.` (`netlify.toml` already sets `publish = "."`).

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

The script uses only the Python standard library. It caches downloaded CardCorpus files under `.cache/cardcorpus/` (ignored by git) and writes `data/cards.json`, `data/meta.json` and `data/checklist.json`. If you change the spreadsheet, run the script again; checklist rows are matched by card name, set, number and the two Japanese-only aliases in the script.

## Project layout

```
index.html                       single-page shell
styles.css                       hand-written theme + responsive styles
app.js                           gallery, filters, modals, collection tracker
favicon.svg                      slime mark
data/cards.json                  generated card + variant dataset
data/meta.json                   generated stats, languages, sets, artworks, guide sheets
data/checklist.json              generated starter checklist + matched card keys
scripts/build_data.py            regenerates data/ from CardCorpus + the xlsx
Grimer_Muk_Multilingual_and_Variants.xlsx   original spreadsheet source
netlify.toml                     Netlify publish + headers config
```
