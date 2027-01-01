/* Grimer & Muk Archive — vanilla JS, no build step. */
(() => {
  'use strict';

  const STORAGE_OWNED = 'mukgallery.owned.v1';
  const STORAGE_THEME = 'mukgallery.theme.v1';
  const STORAGE_BINDER = 'mukgallery.binder.v3';
  const VIEWS = ['gallery', 'binder', 'species', 'checklist', 'guide'];
  const XLSX_CODE_MAP = {
    EN: 'en', DE: 'de', FR: 'fr', IT: 'it', ES: 'es', 'ES-LA': 'es-419', PT: 'pt',
    NL: 'nl', JA: 'ja', KO: 'ko', 'ZH-S': 'zh-Hans', 'ZH-T': 'zh-Hant', TH: 'th', ID: 'id',
  };

  const state = {
    view: 'gallery',
    q: '',
    species: 'all',
    languages: new Set(),
    form: 'all',
    rarity: 'all',
    finish: 'all',
    owned: 'all',
    set: 'all',
    sort: 'oldest',
    activeCardKey: null,
    selectedVariantKey: null,
    activeArtworkId: null,
    artworkModalLanguage: null,
    ownedMap: {},
    binder: null,
    editingPocket: null,
    editingPageId: null,
    pocketDraft: null,
    dragPocket: null,
    suppressPocketClick: 0,
    speciesDex: null,
    speciesData: null,
    speciesLoading: false,
    speciesError: null,
    speciesSearch: '',
    speciesGeneration: 'all',
    speciesIndex: null,
    speciesSets: null,
    speciesFilters: {
      q: '',
      languages: new Set(),
      form: 'all',
      set: 'all',
      rarity: 'all',
      owned: 'all',
      sort: 'oldest',
    },
  };

  let cards = [];
  let meta = null;
  let checklist = [];
  let cardsByKey = new Map();
  let variantsByKey = new Map();
  let languagesByCode = new Map();
  let artworks = [];
  let sets = [];
  let lastFocused = null;
  let toastTimer = null;
  const artworkLookup = new Map();
  const speciesDataCache = new Map();
  const speciesSummaryCache = new Map();
  const setFileCache = new Map();
  const marketFileCache = new Map();
  const priceFileCache = new Map();
  let vocabPromise = null;
  const API_BASE = 'https://pokemon.cardcorpus.com/v1/';
  const CARDMARKET_PRODUCT_URL = 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=';
  const CARDMARKET_SEARCH_URL = 'https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=';
  const PRICES_BASE = 'https://prices.cardcorpus.com/';
  const PRICES_SETS_URL = `${PRICES_BASE}sets.json`;
  const PRICE_BATCH_SIZE = 64;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ------------------------------------------------------------------
  // Small utilities
  // ------------------------------------------------------------------
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function fold(value) {
    return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
  }

  function unique(values) {
    return Array.from(new Set(values.filter(Boolean)));
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return iso;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }

  function imgUrl(id, width = 480) {
    return id ? `https://img.cardcorpus.com/s1/${width}/${id}.avif` : '';
  }

  function cardmarketProductUrl(product) {
    return `${CARDMARKET_PRODUCT_URL}${encodeURIComponent(product)}`;
  }

  function cardmarketSearchUrl(card) {
    const query = [card.englishName || card.name, card.set?.englishName || card.set?.name]
      .filter(Boolean).join(' ');
    return `${CARDMARKET_SEARCH_URL}${encodeURIComponent(query)}`;
  }

  function formatPriceEur(value) {
    if (!Number.isFinite(value)) return '';
    return new Intl.NumberFormat('en-IE', {
      style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(value);
  }

  function imageTag(id, opts = {}) {
    const { alt = '', width = 480, sizes = '220px', eager = false, className = '' } = opts;
    if (!id) return '';
    const src = imgUrl(id, width);
    const srcset = width >= 960
      ? `${imgUrl(id, 480)} 480w, ${imgUrl(id, 960)} 960w`
      : `${imgUrl(id, 240)} 240w, ${imgUrl(id, 480)} 480w, ${imgUrl(id, 960)} 960w`;
    return `<img${className ? ` class="${esc(className)}"` : ''} src="${src}" srcset="${srcset}" sizes="${esc(sizes)}" alt="${esc(alt)}" loading="${eager ? 'eager' : 'lazy'}" decoding="async" draggable="false" onerror="this.classList.add('is-broken')">`;
  }

  function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.classList.remove('is-visible'), 2300);
  }

  function langName(code) {
    const lang = languagesByCode.get(code);
    return lang ? lang.name : code;
  }

  function speciesLabel(dex) {
    return dex === 88 ? 'Grimer' : 'Muk';
  }

  function formLabelFor(card) {
    return card.formGroup === 'alolan' ? 'Alolan' : card.formGroup === 'dual' ? 'Base + Alolan' : '';
  }

  function rarityValue(card) {
    return card.rarityLabel || card.rarity || '__none__';
  }

  function rarityLabel(value) {
    if (!value || value === 'all') return 'All rarities';
    return value === '__none__' ? 'No rarity mark' : value;
  }

  // ------------------------------------------------------------------
  // Theme
  // ------------------------------------------------------------------
  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem(STORAGE_THEME); } catch (e) { /* ignore */ }
    const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    const theme = saved === 'light' || saved === 'dark' ? saved : (prefersLight ? 'light' : 'dark');
    document.documentElement.dataset.theme = theme;
    updateThemeIcon();
  }

  function updateThemeIcon() {
    const dark = document.documentElement.dataset.theme !== 'light';
    const icon = $('#themeIcon');
    if (icon) icon.textContent = dark ? '🌙' : '☀️';
    const btn = $('#themeToggle');
    if (btn) btn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(STORAGE_THEME, next); } catch (e) { /* ignore */ }
    updateThemeIcon();
  }

  // ------------------------------------------------------------------
  // Collection storage
  // ------------------------------------------------------------------
  // Owned keys for lazily loaded species variants are not in variantsByKey until a card is opened,
  // so keep anything shaped like "{set}|{card}|{variant}" rather than dropping it on page load.
  const isValidOwnedKey = (key) => typeof key === 'string'
    && (variantsByKey.has(key) || /^[^|]+\|[^|]+\|.+$/.test(key));

  function loadOwned() {
    try {
      const raw = localStorage.getItem(STORAGE_OWNED);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};
      const out = {};
      for (const key of Object.keys(parsed)) {
        if (parsed[key] && isValidOwnedKey(key)) out[key] = true;
      }
      return out;
    } catch (e) {
      return {};
    }
  }

  function saveOwned() {
    try {
      localStorage.setItem(STORAGE_OWNED, JSON.stringify(state.ownedMap));
    } catch (e) {
      toast('Browser storage is unavailable — collection changes may not persist.');
    }
  }

  const isVariantOwned = (key) => !!state.ownedMap[key];
  function ownedVariantCount(card) {
    if (card.variants && card.variants.length) {
      return card.variants.reduce((n, v) => n + (state.ownedMap[v.key] ? 1 : 0), 0);
    }
    const prefix = `${card.set.id}|${card.id}|`;
    let count = 0;
    for (const key of Object.keys(state.ownedMap)) {
      if (state.ownedMap[key] && key.startsWith(prefix)) count += 1;
    }
    return count;
  }
  const isCardOwned = (card) => ownedVariantCount(card) > 0;
  const artworkOwnedCount = (artwork) => (artwork._cards || []).reduce((n, c) => n + ownedVariantCount(c), 0);
  const isArtworkOwned = (artwork) => artworkOwnedCount(artwork) > 0;

  function refreshProgress() {
    const pill = $('#collectionPill');
    if (state.view === 'species' && state.speciesData) {
      const ownedSpecies = state.speciesData.cards.reduce((n, c) => n + ownedVariantCount(c), 0);
      if (pill) pill.textContent = `${ownedSpecies} owned`;
      return;
    }
    const ownedVariants = cards.reduce((n, c) => n + ownedVariantCount(c), 0);
    const ownedCards = cards.filter(isCardOwned).length;
    const totalVariants = meta.stats.variantCount;
    const totalCards = meta.stats.cardCount;
    const pct = totalVariants ? (ownedVariants / totalVariants) * 100 : 0;

    if (pill) pill.textContent = `${ownedVariants} / ${totalVariants}`;
    const summary = $('#stripSummary');
    if (summary) summary.textContent = `${ownedVariants} of ${totalVariants} variants owned · ${ownedCards} of ${totalCards} cards started`;
    const fill = $('#stripProgressFill');
    if (fill) fill.style.width = `${pct}%`;
    const track = $('#stripProgress');
    if (track) track.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  function toggleVariant(vKey, force) {
    if (!variantsByKey.has(vKey)) return;
    const want = force === undefined ? !state.ownedMap[vKey] : !!force;
    if (want) state.ownedMap[vKey] = true;
    else delete state.ownedMap[vKey];
    saveOwned();
    refreshProgress();
    renderCurrentView();
    refreshOpenModals();
  }

  function setCardOwned(card, want) {
    if (!card) return;
    if (want) {
      const defaultVariant = card.variants.find((v) => v.default) || card.variants.find((v) => v.id === card.defaultVariant) || card.variants[0];
      if (defaultVariant) state.ownedMap[defaultVariant.key] = true;
    } else {
      for (const v of card.variants) delete state.ownedMap[v.key];
    }
    saveOwned();
    refreshProgress();
    renderCurrentView();
    refreshOpenModals();
  }

  function setArtworkOwned(artwork, want) {
    if (!artwork) return;
    if (want) {
      const representative = cardsByKey.get(artwork.coverKey) || artwork._cards[0];
      setCardOwned(representative, true);
      return;
    }
    for (const card of artwork._cards) {
      for (const variant of card.variants) delete state.ownedMap[variant.key];
    }
    saveOwned();
    refreshProgress();
    renderCurrentView();
    refreshOpenModals();
  }

  function toggleDefaultVariant(card) {
    if (!card) return;
    const defaultVariant = card.variants.find((v) => v.default) || card.variants.find((v) => v.id === card.defaultVariant) || card.variants[0];
    if (defaultVariant) toggleVariant(defaultVariant.key);
  }

  function markAllVariants(card) {
    if (!card) return;
    for (const v of card.variants) state.ownedMap[v.key] = true;
    saveOwned();
    refreshProgress();
    renderCurrentView();
    refreshOpenModals();
  }

  function exportCollection() {
    const payload = {
      app: 'Grimer & Muk Archive',
      version: 1,
      exportedAt: new Date().toISOString(),
      owned: Object.keys(state.ownedMap),
    };
    const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'grimer-muk-collection.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast(`Exported ${plural(Object.keys(state.ownedMap).length, 'owned variant', 'owned variants')}`);
  }

  function importCollectionFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        let rawKeys = [];
        if (Array.isArray(parsed)) rawKeys = parsed;
        else if (parsed && Array.isArray(parsed.owned)) rawKeys = parsed.owned;
        else if (parsed && parsed.owned && typeof parsed.owned === 'object') {
          rawKeys = Object.keys(parsed.owned).filter((k) => parsed.owned[k]);
        } else if (parsed && typeof parsed === 'object') {
          rawKeys = Object.keys(parsed).filter((k) => parsed[k]);
        }
        const valid = rawKeys.filter((k) => isValidOwnedKey(k));
        state.ownedMap = {};
        for (const key of valid) state.ownedMap[key] = true;
        saveOwned();
        refreshProgress();
        renderCurrentView();
        refreshOpenModals();
        toast(`Imported ${plural(valid.length, 'owned variant', 'owned variants')}${rawKeys.length !== valid.length ? ` (${rawKeys.length - valid.length} unrecognised skipped)` : ''}`);
      } catch (err) {
        toast('Could not read that collection file.');
      }
    };
    reader.onerror = () => toast('Could not read that collection file.');
    reader.readAsText(file);
  }

  function resetCollection() {
    if (!Object.keys(state.ownedMap).length) {
      toast('Your collection is already empty.');
      return;
    }
    if (!window.confirm('Clear every owned marking in this browser? Export a backup first if you want to keep it.')) return;
    state.ownedMap = {};
    saveOwned();
    refreshProgress();
    renderCurrentView();
    refreshOpenModals();
    toast('Collection cleared.');
  }

  // ------------------------------------------------------------------
  // URL state
  // ------------------------------------------------------------------
  function readURL() {
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    if (VIEWS.includes(view)) state.view = view;
    if (state.view === 'species') {
      const dex = Number(params.get('dex'));
      if (Number.isInteger(dex) && dex > 0) state.speciesDex = dex;
      const card = params.get('card');
      if (card) state.activeCardKey = card;
      const artwork = params.get('artwork');
      if (artwork) state.activeArtworkId = artwork;
      return;
    }
    if (params.has('q')) state.q = params.get('q') || '';
    const species = params.get('species');
    if (species === '88' || species === '89') state.species = species;
    const form = params.get('form');
    if (['base', 'alolan', 'dual'].includes(form)) state.form = form;
    const rarity = params.get('rarity');
    if (rarity) state.rarity = rarity;
    const finish = params.get('finish');
    if (finish) state.finish = finish;
    const owned = params.get('owned');
    if (['all', 'owned', 'missing'].includes(owned)) state.owned = owned;
    const set = params.get('set');
    if (set && sets.some((s) => s.id === set)) state.set = set;
    const sort = params.get('sort');
    if (['oldest', 'newest', 'name', 'printings', 'languages'].includes(sort)) state.sort = sort;
    const langs = params.get('lang');
    if (langs) {
      for (const code of langs.split(',')) {
        if (languagesByCode.has(code)) state.languages.add(code);
      }
    }
    const card = params.get('card');
    if (card && cardsByKey.has(card)) state.activeCardKey = card;
    const artwork = params.get('artwork');
    if (artwork && artworks.some((a) => a.id === artwork)) state.activeArtworkId = artwork;
  }

  function writeURL() {
    const params = new URLSearchParams();
    params.set('view', state.view);
    if (state.view === 'species') {
      if (state.speciesDex) params.set('dex', state.speciesDex);
      if (state.activeCardKey) params.set('card', state.activeCardKey);
      if (state.activeArtworkId) params.set('artwork', state.activeArtworkId);
      const query = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
      return;
    }
    if (state.q) params.set('q', state.q);
    if (state.species !== 'all') params.set('species', state.species);
    if (state.languages.size) params.set('lang', Array.from(state.languages).join(','));
    if (state.form !== 'all') params.set('form', state.form);
    if (state.rarity !== 'all') params.set('rarity', state.rarity);
    if (state.finish !== 'all') params.set('finish', state.finish);
    if (state.owned !== 'all') params.set('owned', state.owned);
    if (state.set !== 'all') params.set('set', state.set);
    if (state.sort !== 'oldest') params.set('sort', state.sort);
    if (state.activeCardKey) params.set('card', state.activeCardKey);
    if (state.activeArtworkId) params.set('artwork', state.activeArtworkId);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  }

  // ------------------------------------------------------------------
  // Filtering and sorting
  // ------------------------------------------------------------------
  function filterGalleryArtworks() {
    const tokens = fold(state.q).split(/\s+/).filter(Boolean);
    const list = artworks.filter((artwork) => {
      if (state.species !== 'all' && String(artwork.dex) !== state.species) return false;
      if (state.form !== 'all' && artwork.formGroup !== state.form) return false;
      if (state.languages.size && !artwork.languages.some((code) => state.languages.has(code))) return false;
      if (state.set !== 'all' && !artwork._setIds.has(state.set)) return false;
      if (state.rarity !== 'all' && !artwork._rarities.has(state.rarity)) return false;
      if (state.finish !== 'all' && !artwork._finishes.has(state.finish)) return false;
      if (state.owned === 'owned' && !isArtworkOwned(artwork)) return false;
      if (state.owned === 'missing' && isArtworkOwned(artwork)) return false;
      if (tokens.length && !tokens.every((token) => artwork._searchFold.includes(token))) return false;
      return true;
    });

    const byOldest = (a, b) => (a._sortKey || '').localeCompare(b._sortKey || '')
      || a.title.localeCompare(b.title)
      || a.id.localeCompare(b.id);
    const comparators = {
      oldest: byOldest,
      newest: (a, b) => byOldest(b, a),
      name: (a, b) => a.title.localeCompare(b.title) || byOldest(a, b),
      printings: (a, b) => (b.cardCount - a.cardCount) || (b.languageCount - a.languageCount) || byOldest(a, b),
      languages: (a, b) => (b.languageCount - a.languageCount) || (b.cardCount - a.cardCount) || byOldest(a, b),
    };
    list.sort(comparators[state.sort] || byOldest);
    return list;
  }

  // ------------------------------------------------------------------
  // Rendering: static pieces
  // ------------------------------------------------------------------
  function renderHero() {
    const s = meta.stats;
    const lede = $('#heroLede');
    if (lede) {
      lede.textContent = `${s.artworkCount} unique artworks of Grimer, Muk and their Alolan forms — one tile per artwork, with every language option shown. ${plural(s.cardCount, 'card printing', 'card printings')} and ${s.variantCount} tracked variants across ${s.languageCount} languages, from ${s.earliest ? s.earliest.slice(0, 4) : '1997'} to ${s.latest ? s.latest.slice(0, 4) : 'today'}.`;
    }
    const stats = $('#heroStats');
    if (stats) {
      stats.innerHTML = [
        [s.artworkCount, 'artworks'],
        [s.cardCount, 'printings'],
        [s.variantCount, 'variants'],
        [s.languageCount, 'languages'],
      ].map(([n, label]) => `<span class="stat-pill"><strong>${esc(n)}</strong>${esc(label)}</span>`).join('');
    }
    const fan = $('#heroFan');
    if (fan) {
      const candidates = ['english/fossil|48', 'english/fossil|13', 'english/burning-shadows|138'];
      let chosen = candidates.map((key) => cardsByKey.get(key)).filter(Boolean);
      if (chosen.length < 3) chosen = cards.filter((c) => c.catalog === 'english').slice(0, 3);
      fan.innerHTML = chosen.slice(0, 3).map((card) => `
        <button type="button" class="fan-card" data-open-artwork="${esc(card.artworkId)}" aria-label="Open artwork ${esc(card.name)}">
          ${imageTag(card.displayImage, { alt: `${card.name} — ${card.set.name}`, width: 480, sizes: '220px', eager: true })}
          <span class="fan-label"><span>${esc(card.englishName)}</span><span title="${esc(card.languageName)}">${esc(card.languageShort)}</span></span>
        </button>`).join('');
    }
  }

  function renderFilters() {
    const artworkTotal = artworks.length;

    // Species chips (one count per artwork, not per printing).
    const speciesBox = $('#speciesFilters');
    if (speciesBox) {
      const grimer = artworks.filter((a) => a.dex === 88).length;
      const muk = artworks.filter((a) => a.dex === 89).length;
      const items = [
        { value: 'all', label: 'All artworks', count: artworkTotal },
        { value: '88', label: 'Grimer', count: grimer },
        { value: '89', label: 'Muk', count: muk },
      ];
      speciesBox.innerHTML = items.map((item) => `<button type="button" class="chip" data-species="${item.value}">${esc(item.label)} <span class="chip-count">${item.count}</span></button>`).join('');
    }

    // Language chips: how many artworks are available in each language.
    const langBox = $('#languageFilters');
    if (langBox) {
      const langCounts = new Map();
      for (const artwork of artworks) {
        for (const code of artwork.languages) langCounts.set(code, (langCounts.get(code) || 0) + 1);
      }
      const active = meta.languages.filter((l) => l.cardCount > 0);
      const parts = [`<button type="button" class="chip" data-lang="all">All languages <span class="chip-count">${artworkTotal}</span></button>`];
      for (const lang of active) {
        parts.push(`<button type="button" class="chip lang-chip" data-lang="${esc(lang.code)}" title="${esc(lang.name)}"><span class="flag" aria-hidden="true">${esc(lang.flag)}</span>${esc(lang.name)} <span class="chip-count">${langCounts.get(lang.code) || 0}</span></button>`);
      }
      langBox.innerHTML = parts.join('');
    }

    // Form select
    const formSelect = $('#formSelect');
    if (formSelect) {
      const counts = new Map();
      for (const artwork of artworks) counts.set(artwork.formGroup, (counts.get(artwork.formGroup) || 0) + 1);
      formSelect.innerHTML = `<option value="all">All forms (${artworkTotal})</option>` + meta.formGroups.map((fg) => `<option value="${esc(fg.value)}">${esc(fg.label)} (${counts.get(fg.value) || 0})</option>`).join('');
    }

    // Rarity select: artworks that have at least one printing with that rarity.
    const raritySelect = $('#raritySelect');
    if (raritySelect) {
      const counts = new Map();
      for (const artwork of artworks) {
        for (const value of artwork._rarities) counts.set(value, (counts.get(value) || 0) + 1);
      }
      const entries = Array.from(counts.entries()).sort((a, b) => {
        if (a[0] === '__none__') return 1;
        if (b[0] === '__none__') return -1;
        return b[1] - a[1] || rarityLabel(a[0]).localeCompare(rarityLabel(b[0]));
      });
      raritySelect.innerHTML = `<option value="all">All rarities</option>` + entries.map(([value, count]) => `<option value="${esc(value)}">${esc(rarityLabel(value))} (${count})</option>`).join('');
    }

    // Finish select: artworks with at least one variant in that finish.
    const finishSelect = $('#finishSelect');
    if (finishSelect) {
      const counts = new Map();
      for (const artwork of artworks) {
        for (const finish of artwork._finishes) counts.set(finish, (counts.get(finish) || 0) + 1);
      }
      const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      finishSelect.innerHTML = `<option value="all">All finishes</option>` + entries.map(([value, count]) => `<option value="${esc(value)}">${esc(value)} (${count})</option>`).join('');
    }

    // Set select grouped by language, counting artworks in each set/product.
    const setSelect = $('#setSelect');
    if (setSelect) {
      const setArtCounts = new Map();
      for (const artwork of artworks) {
        for (const setId of artwork._setIds) setArtCounts.set(setId, (setArtCounts.get(setId) || 0) + 1);
      }
      const groups = new Map();
      for (const set of sets) {
        const code = set.language || '';
        const lang = languagesByCode.get(code);
        const key = lang ? lang.code : (set.catalog || 'other');
        if (!groups.has(key)) groups.set(key, { order: lang ? lang.order : 99, name: lang ? lang.name : (set.catalog || 'Other'), items: [] });
        groups.get(key).items.push(set);
      }
      const ordered = Array.from(groups.values()).sort((a, b) => a.order - b.order);
      setSelect.innerHTML = `<option value="all">All sets &amp; products (${sets.length})</option>` + ordered.map((group) => {
        group.items.sort((a, b) => (a.englishName || a.name || '').localeCompare(b.englishName || b.name || '') || String(a.released || '').localeCompare(String(b.released || '')));
        const options = group.items.map((set) => {
          const name = set.englishName || set.name;
          const year = set.released ? set.released.slice(0, 4) : '—';
          const artCount = setArtCounts.get(set.id) || 0;
          return `<option value="${esc(set.id)}" title="${esc(set.name)}">${esc(name)} · ${esc(year)} (${artCount} ${artCount === 1 ? 'artwork' : 'artworks'})</option>`;
        }).join('');
        return `<optgroup label="${esc(group.name)} (${group.items.length})">${options}</optgroup>`;
      }).join('');
    }
  }

  function syncFilterUI() {
    const searchInput = $('#searchInput');
    if (searchInput && document.activeElement !== searchInput) searchInput.value = state.q;
    else if (searchInput) searchInput.value = state.q;
    const clearSearch = $('#clearSearch');
    if (clearSearch) clearSearch.classList.toggle('hidden', !state.q);
    const sortSelect = $('#sortSelect');
    if (sortSelect) sortSelect.value = state.sort;
    const formSelect = $('#formSelect');
    if (formSelect) formSelect.value = state.form;
    const raritySelect = $('#raritySelect');
    if (raritySelect) raritySelect.value = state.rarity;
    const finishSelect = $('#finishSelect');
    if (finishSelect) finishSelect.value = state.finish;
    const ownedSelect = $('#ownedSelect');
    if (ownedSelect) ownedSelect.value = state.owned;
    const setSelect = $('#setSelect');
    if (setSelect) setSelect.value = state.set;

    $$('#speciesFilters .chip').forEach((chip) => {
      chip.classList.toggle('is-active', chip.dataset.species === state.species);
    });
    $$('#languageFilters .chip').forEach((chip) => {
      const code = chip.dataset.lang;
      const active = code === 'all' ? state.languages.size === 0 : state.languages.has(code);
      chip.classList.toggle('is-active', active);
    });

    renderActiveFilters();
    const moreCount = [state.form !== 'all', state.rarity !== 'all', state.finish !== 'all', state.owned !== 'all', state.set !== 'all'].filter(Boolean).length;
    const badge = $('#moreFilterBadge');
    if (badge) {
      badge.textContent = String(moreCount);
      badge.classList.toggle('hidden', moreCount === 0);
    }
    if (moreCount > 0) {
      const more = $('#moreFilters');
      if (more) more.open = true;
    }
  }

  function renderActiveFilters() {
    const box = $('#activeFilters');
    if (!box) return;
    const items = [];
    if (state.q) items.push({ kind: 'q', value: '', label: `Search: “${state.q}”` });
    if (state.species !== 'all') items.push({ kind: 'species', value: '', label: speciesLabel(Number(state.species)) });
    for (const code of Array.from(state.languages).sort((a, b) => (languagesByCode.get(a)?.order || 99) - (languagesByCode.get(b)?.order || 99))) {
      const lang = languagesByCode.get(code);
      items.push({ kind: 'language', value: code, label: `${lang ? `${lang.flag} ` : ''}${lang ? lang.name : code}` });
    }
    if (state.form !== 'all') items.push({ kind: 'form', value: '', label: meta.formGroups.find((f) => f.value === state.form)?.label || state.form });
    if (state.rarity !== 'all') items.push({ kind: 'rarity', value: '', label: rarityLabel(state.rarity) });
    if (state.finish !== 'all') items.push({ kind: 'finish', value: '', label: state.finish });
    if (state.owned !== 'all') items.push({ kind: 'owned', value: '', label: state.owned === 'owned' ? 'Owned only' : 'Not owned yet' });
    if (state.set !== 'all') {
      const set = sets.find((s) => s.id === state.set);
      items.push({ kind: 'set', value: '', label: set ? (set.englishName || set.name) : state.set });
    }
    box.innerHTML = items.map((item) => `<span class="active-filter">${esc(item.label)}<button type="button" data-remove-filter="${item.kind}" data-remove-value="${esc(item.value)}" aria-label="Remove ${esc(item.label)} filter">×</button></span>`).join('');
    box.classList.toggle('hidden', items.length === 0);
  }

  function clearAllFilters() {
    state.q = '';
    state.species = 'all';
    state.languages = new Set();
    state.form = 'all';
    state.rarity = 'all';
    state.finish = 'all';
    state.owned = 'all';
    state.set = 'all';
    syncFilterUI();
    renderGallery();
    writeURL();
  }

  // ------------------------------------------------------------------
  // Rendering: gallery tiles
  // ------------------------------------------------------------------
  function artworkTileHTML(artwork) {
    const owned = artworkOwnedCount(artwork);
    const totalVariants = artwork._totalVariants || 0;
    const formTag = artwork.formGroup !== 'base'
      ? `<span class="mini-tag ${esc(artwork.formGroup)}">${esc(artwork.formLabel || (artwork.formGroup === 'alolan' ? 'Alolan' : 'Base + Alolan'))}</span>`
      : '';
    const langs = artwork.languages.map((code) => languagesByCode.get(code)).filter(Boolean);
    const langButtons = langs.map((lang) => `<button type="button" class="lang-code-btn${state.languages.has(lang.code) ? ' is-active' : ''}" data-open-artwork="${esc(artwork.id)}" data-artwork-lang="${esc(lang.code)}" title="${esc(lang.name)} — show printings in ${esc(lang.name)}" aria-label="Show ${esc(artwork.title)} printings in ${esc(lang.name)}">${esc(lang.short)}</button>`).join('');
    const cover = artwork.cover
      ? imageTag(artwork.cover, { alt: `${artwork.title} artwork`, width: 480, sizes: '(max-width: 620px) 45vw, 260px' })
      : '';
    return `<article class="artwork-card gallery-artwork" data-artwork-id="${esc(artwork.id)}">
      <button type="button" class="artwork-open" data-open-artwork="${esc(artwork.id)}" aria-label="Open artwork ${esc(artwork.title)} — ${plural(artwork.cardCount, 'printing', 'printings')} in ${plural(artwork.languageCount, 'language', 'languages')}">
        <span class="artwork-cover">
          ${cover}
          ${owned ? `<span class="artwork-owned">✓ ${owned}/${totalVariants} owned</span>` : ''}
          <span class="artwork-count">${plural(artwork.cardCount, 'printing', 'printings')}</span>
        </span>
        <span class="artwork-meta">
          <span class="artwork-title-row"><span class="artwork-title">${esc(artwork.title)}</span>${formTag}</span>
          <span class="artwork-sub">${esc(artwork.firstSet || '')} · ${esc(artwork.firstYear || '—')}</span>
        </span>
      </button>
      <div class="artwork-langs">
        <span class="artwork-langs-label">${plural(artwork.languageCount, 'language', 'languages')}</span>
        <div class="artwork-lang-list">${langButtons}</div>
      </div>
    </article>`;
  }

  function renderGallery() {
    const container = $('#cardGrid');
    const resultCount = $('#resultCount');
    const toggleOwnedBtn = $('#toggleOwnedViewBtn');
    if (!container) return;
    if (!artworks.length) return;

    const filtered = filterGalleryArtworks();
    const totalPrintings = filtered.reduce((n, a) => n + a.cardCount, 0);
    const totalLanguages = new Set();
    filtered.forEach((a) => a.languages.forEach((code) => totalLanguages.add(code)));
    const hasFilters = !!(state.q || state.species !== 'all' || state.languages.size || state.form !== 'all' || state.rarity !== 'all' || state.finish !== 'all' || state.owned !== 'all' || state.set !== 'all');

    resultCount.innerHTML = filtered.length
      ? `<strong>${filtered.length}</strong> ${filtered.length === 1 ? 'artwork' : 'artworks'} · ${totalPrintings} printings${hasFilters ? ' match your filters' : ` in ${totalLanguages.size} languages`}`
      : 'No artworks match your filters';

    if (toggleOwnedBtn) {
      toggleOwnedBtn.hidden = false;
      toggleOwnedBtn.textContent = state.owned === 'owned' ? 'Show all artworks' : 'Show owned only';
    }

    if (!filtered.length) {
      container.innerHTML = `<div class="empty-state"><strong>No artwork found</strong>Try a different search or clear some filters.<br><button type="button" class="btn primary small" data-clear-filters style="margin-top:14px">Clear all filters</button></div>`;
      return;
    }

    const sections = [
      { dex: 88, kicker: 'Species 088', title: 'Grimer' },
      { dex: 89, kicker: 'Species 089', title: 'Muk' },
    ];
    container.innerHTML = sections.map((section) => {
      const list = filtered.filter((a) => a.dex === section.dex);
      if (!list.length) return '';
      const printings = list.reduce((n, a) => n + a.cardCount, 0);
      const langs = new Set();
      list.forEach((a) => a.languages.forEach((code) => langs.add(code)));
      return `<section class="species-section" aria-labelledby="species-${section.dex}">
        <div class="species-head">
          <div>
            <p class="eyebrow">${esc(section.kicker)}</p>
            <h2 id="species-${section.dex}">${esc(section.title)}</h2>
          </div>
          <p class="species-stats">${plural(list.length, 'artwork', 'artworks')} · ${plural(printings, 'printing', 'printings')} · ${plural(langs.size, 'language', 'languages')}</p>
        </div>
        <div class="artwork-grid">${list.map(artworkTileHTML).join('')}</div>
      </section>`;
    }).join('');
  }

  function renderArtworkModal(preserveScroll = false) {
    const panel = $('#artworkModal .modal-panel');
    const content = $('#artworkModalContent');
    if (!panel || !content) return;
    const artwork = artworkLookup.get(state.activeArtworkId);
    if (!artwork) return;
    const scrollTop = panel.scrollTop;

    const availableCodes = artwork.languages.filter((code) => languagesByCode.has(code));
    let modalLang = state.artworkModalLanguage;
    if (modalLang && !availableCodes.includes(modalLang)) modalLang = null;
    state.artworkModalLanguage = modalLang;

    const allGroupCards = (artwork._cards || []).slice().sort((a, b) => (a.languageOrder - b.languageOrder)
      || (a.released.sort || '').localeCompare(b.released.sort || '')
      || a.key.localeCompare(b.key));
    const groupCards = modalLang ? allGroupCards.filter((c) => c.language === modalLang) : allGroupCards;

    const langButtons = [
      `<button type="button" class="flag-pill${modalLang ? '' : ' is-active'}" data-artwork-modal-lang="" title="Show every language">All ${availableCodes.length}</button>`,
      ...availableCodes.map((code) => {
        const lang = languagesByCode.get(code);
        return `<button type="button" class="flag-pill${modalLang === code ? ' is-active' : ''}" data-artwork-modal-lang="${esc(code)}" title="${esc(lang.name)}">${esc(lang.short)}</button>`;
      }),
    ].join('');

    const cover = artwork.cover ? imageTag(artwork.cover, { alt: `${artwork.title} artwork`, width: 480, sizes: '150px' }) : '';
    const printings = groupCards.map((card) => {
      const owned = ownedVariantCount(card);
      return `<button type="button" class="printing-card${owned ? ' is-owned' : ''}" data-open-card="${esc(card.key)}" aria-label="Open ${esc(card.name)} — ${esc(card.languageName)} ${esc(card.number.printed || '')}">
        ${card.displayImage ? imageTag(card.displayImage, { alt: `${card.name} — ${card.set.englishName || card.set.name}`, width: 240, sizes: '160px' }) : ''}
        <span class="printing-name">${esc(card.name)}</span>
        <span class="printing-sub" title="${esc(card.languageName)}">${esc(card.languageShort)} · ${esc(card.set.englishName || card.set.name)} · ${esc(card.number.printed || card.number.short || '')}</span>
        ${owned ? `<span class="printing-owned">✓ ${owned}${card.variants && card.variants.length ? `/${card.variantCount}` : ''} owned</span>` : ''}
      </button>`;
    }).join('');

    const filterNote = modalLang ? `Showing ${plural(groupCards.length, 'printing', 'printings')} in ${esc(languagesByCode.get(modalLang)?.name || modalLang)}. ` : '';
    content.innerHTML = `
      <div class="artwork-modal-head">
        <div class="artwork-modal-cover">${cover}</div>
        <div>
          <p class="eyebrow">Artwork index · ${artwork.kind === 'painting' ? 'shared painting' : 'unique card'}</p>
          <h2 id="artworkModalTitle">${esc(artwork.title)}</h2>
          <p>${plural(artwork.cardCount, 'printing', 'printings')} across ${plural(artwork.languageCount, 'language', 'languages')} · first seen ${esc(artwork.firstYear || '—')}${artwork.firstSet ? ` · first set: ${esc(artwork.firstSet)}` : ''}</p>
          <div class="artwork-modal-flags" role="group" aria-label="Filter printings by language">${langButtons}</div>
          <p class="fine-print">${filterNote}Open any printing below to see its variants, set details and collection checkboxes. The same artwork may be reused on a card with different game text or a later reprint.</p>
        </div>
      </div>
      <div class="artwork-printings">${printings}</div>`;
    if (preserveScroll) panel.scrollTop = scrollTop;
  }

  function cardmarketPriceForVariant(card, variant) {
    if (!card._priceLoaded) return { state: card._priceLoading ? 'loading' : 'idle' };
    const variants = card._priceInfo?.variants || null;
    if (!variants) return { state: 'empty' };
    const variantPrices = variants[String(variant.id)] || null;
    const price = variantPrices?.cardmarket || null;
    if (!price || !Number.isFinite(price.price)) return { state: 'empty' };
    return {
      state: 'ready',
      price,
      day: card._priceInfo.day || null,
    };
  }

  function renderCardModal(preserveScroll = false) {
    const panel = $('#cardModal .modal-panel');
    const content = $('#cardModalContent');
    if (!panel || !content) return;
    const card = cardsByKey.get(state.activeCardKey);
    if (!card) return;
    const scrollTop = panel.scrollTop;

    let selected = card.variants.find((v) => v.key === state.selectedVariantKey)
      || card.variants.find((v) => v.id === card.defaultVariant)
      || card.variants.find((v) => v.default)
      || card.variants[0];
    if (!selected) return;
    state.selectedVariantKey = selected.key;

    const setLabel = card.set.name !== card.set.englishName
      ? `${card.set.name} <span class="cell-sub">(${esc(card.set.englishName)})</span>`
      : esc(card.set.name);
    const variantChips = unique([
      selected.finishLabel,
      selected.editionLabel,
      selected.roleLabel,
      selected.stampLabel,
      selected.serialCode ? `Serial ${selected.serialCode}` : null,
      selected.eReaderStrip ? 'e-Reader strip' : null,
    ]).map((chip) => `<span class="variant-chip">${esc(chip)}</span>`).join('');
    const distributions = selected.distributions && selected.distributions.length
      ? `<span class="variant-dist">Distribution: ${esc(selected.distributions.map((d) => d.name || d.id).join(', '))}</span>`
      : '';

    const imageNoteParts = [];
    if (selected.imageIsFallback) {
      imageNoteParts.push(card.displayImageSource === 'artwork'
        ? 'No photo of this printing is on CardCorpus yet — showing the same artwork from another printing.'
        : 'No photo of this variant is on CardCorpus yet — showing another printing’s photo.');
    }
    if (selected.imageOf && selected.imageOf !== selected.id) {
      imageNoteParts.push('CardCorpus uses another variant’s photo for this picture.');
    }
    const watermark = selected.watermark || card.watermark;
    if (watermark) imageNoteParts.push(`This picture carries the watermark “${watermark}”.`);
    const imageNote = imageNoteParts.length
      ? `<p class="image-note is-warning">${esc(imageNoteParts.join(' '))}</p>`
      : `<p class="image-note">Picture from CardCorpus · ${esc(selected.name)}${selected.finishLabel ? ` · ${esc(selected.finishLabel)}` : ''}</p>`;

    const thumbnails = card.variants.map((v) => {
      const owned = isVariantOwned(v.key);
      return `<button type="button" class="variant-thumb${v.key === selected.key ? ' is-active' : ''}${owned ? ' is-owned' : ''}" data-select-variant="${esc(v.key)}" title="${esc(v.name)}${v.finishLabel ? ` · ${esc(v.finishLabel)}` : ''}${owned ? ' · owned' : ''}" aria-label="Show ${esc(v.name)} variant">
        ${v.image ? imageTag(v.image, { alt: `${card.name} — ${v.name}`, width: 240, sizes: '58px' }) : ''}
        <span>${esc(v.name)}</span>
      </button>`;
    }).join('');

    const variantRows = card.variants.map((v) => {
      const owned = isVariantOwned(v.key);
      const chips = unique([v.finishLabel, v.editionLabel, v.roleLabel, v.stampLabel, v.serialCode ? `Serial ${v.serialCode}` : null]).map((chip) => `<span class="variant-chip">${esc(chip)}</span>`).join('');
      const dist = v.distributions && v.distributions.length
        ? `<span class="variant-dist">Distribution: ${esc(v.distributions.map((d) => d.name || d.id).join(', '))}</span>`
        : '';
      return `<div class="variant-row${v.key === selected.key ? ' is-selected' : ''}${owned ? ' is-owned' : ''}">
        <input type="checkbox" class="variant-check" data-variant-check="${esc(v.key)}" ${owned ? 'checked' : ''} aria-label="Mark ${esc(v.name)} variant as owned">
        <button type="button" class="variant-pick" data-select-variant="${esc(v.key)}" aria-label="Show ${esc(v.name)} variant details">
          <span class="variant-pick-thumb">${v.image ? imageTag(v.image, { alt: '', width: 240, sizes: '48px' }) : ''}</span>
          <span class="variant-pick-text">
            <span class="variant-title">${esc(v.name)}${v.default ? '<span class="default-tag">default</span>' : ''}</span>
            <span class="variant-chips">${chips}</span>
            ${v.tell ? `<span class="variant-tell">${esc(v.tell)}</span>` : ''}
            ${v.description ? `<span class="variant-desc">${esc(v.description)}</span>` : ''}
            ${dist}
          </span>
        </button>
      </div>`;
    }).join('');

    const xlsxNotes = card.xlsxNotes && card.xlsxNotes.length
      ? `<section class="detail-section"><h3>From your starter spreadsheet</h3><div class="xlsx-notes">${card.xlsxNotes.map((note) => {
          const bits = [];
          if (note.englishSet || note.englishNo) bits.push(`English: ${note.englishSet || '—'}${note.englishNo ? ` · ${note.englishNo}` : ''}`);
          if (note.japaneseSet || note.japaneseNo) bits.push(`Japanese: ${note.japaneseSet || '—'}${note.japaneseNo ? ` · ${note.japaneseNo}` : ''}`);
          const ref = note.reference && /^https?:\/\//i.test(note.reference)
            ? `<a href="${esc(note.reference)}" target="_blank" rel="noopener">Reference ↗</a>`
            : '';
          return `<div class="note-box">
            <strong>Starter checklist row #${note.rowNumber} · ${esc(note.cardName)}</strong>
            ${bits.length ? `<p>${esc(bits.join('  ·  '))}</p>` : ''}
            ${note.notes ? `<p>${esc(note.notes)}</p>` : ''}
            ${note.conditionNotes ? `<p>Condition / variant notes: ${esc(note.conditionNotes)}</p>` : ''}
            ${ref}
          </div>`;
        }).join('')}</div></section>`
      : '';

    const artwork = artworkLookup.get(card.artworkId);
    const sameArtCards = (artwork ? artwork.cardKeys.map((key) => cardsByKey.get(key)).filter(Boolean) : [card])
      .sort((a, b) => (a.languageOrder - b.languageOrder) || (a.released.sort || '').localeCompare(b.released.sort || '') || a.key.localeCompare(b.key));
    const sameArt = sameArtCards.map((c) => `<button type="button" class="same-art-item${c.key === card.key ? ' is-current' : ''}" data-open-card="${esc(c.key)}" title="${esc(c.name)} — ${esc(c.set.name)}">
      ${c.displayImage ? imageTag(c.displayImage, { alt: `${c.name} — ${c.languageName}`, width: 240, sizes: '92px' }) : ''}
      <span class="same-art-lang" title="${esc(c.languageName)}">${esc(c.languageShort)}</span>
      <span>${esc(c.set.englishName || c.set.name)} · ${esc(c.number.printed || c.number.short || '')}</span>
    </button>`).join('');

    const owned = ownedVariantCount(card);
    const allOwned = owned === card.variantCount;
    const selectedOwned = isVariantOwned(selected.key);
    const formName = card.formNames.length ? card.formNames.join(' / ') : card.speciesName;
    const artists = card.artists && card.artists.length ? card.artists.join(', ') : (card.credit || '—');
    const setJsonUrl = `https://pokemon.cardcorpus.com/v1/sets/${card.set.id}.json`;
    const selectedMarket = Number.isInteger(selected.cardmarket) ? selected.cardmarket : null;
    const cardMarketIds = Array.isArray(card.cardmarket)
      ? Array.from(new Set(card.cardmarket.filter((p) => Number.isInteger(p))))
      : [];
    const marketIds = selectedMarket ? [selectedMarket] : cardMarketIds;
    const marketLinks = marketIds.length
      ? marketIds.map((product, index) => `<a class="btn subtle small cardmarket-btn" href="${esc(cardmarketProductUrl(product))}" target="_blank" rel="noopener noreferrer" aria-label="View ${esc(card.name)} on Cardmarket (opens in a new tab)" title="Open this product on Cardmarket in a new tab">View on Cardmarket${marketIds.length > 1 ? ` #${index + 1}` : ''} ↗</a>`).join('')
      : `<a class="btn subtle small cardmarket-btn" href="${esc(cardmarketSearchUrl(card))}" target="_blank" rel="noopener noreferrer" aria-label="Search Cardmarket for ${esc(card.name)} (opens in a new tab)" title="No exact Cardmarket product is paired with this printing in CardCorpus — opens a Cardmarket search">Search Cardmarket ↗</a>`;

    const cardmarketPrice = cardmarketPriceForVariant(card, selected);
    let priceFactHTML;
    if (cardmarketPrice.state === 'loading') {
      priceFactHTML = `<span class="cell-sub">Loading price…</span>`;
    } else if (cardmarketPrice.state === 'ready') {
      const cm = cardmarketPrice.price;
      const details = [`trend${cardmarketPrice.day ? ` · ${formatDate(cardmarketPrice.day)}` : ''}`];
      priceFactHTML = `<span class="price-main">${esc(formatPriceEur(cm.price))}</span> <span class="cell-sub">${esc(details.join(''))}</span>`;
    } else {
      priceFactHTML = `<span class="cell-sub">${cardmarketPrice.state === 'idle' ? 'Loading price…' : 'No Cardmarket price for this variant'}</span>`;
    }
    const priceTitleBits = [];
    if (cardmarketPrice.state === 'ready') {
      const cm = cardmarketPrice.price;
      if (Number.isFinite(cm.low)) priceTitleBits.push(`low listing ${formatPriceEur(cm.low)}`);
      if (Number.isFinite(cm.avg)) priceTitleBits.push(`average ${formatPriceEur(cm.avg)}`);
      if (cardmarketPrice.day) priceTitleBits.push(`as of ${formatDate(cardmarketPrice.day)}`);
    }
    const priceFactTitle = priceTitleBits.length ? ` title="${esc(priceTitleBits.join(' · '))}"` : '';

    content.innerHTML = `
      <div class="detail-grid">
        <div class="detail-visual">
          <div class="detail-art">
            ${selected.image ? imageTag(selected.image, { alt: `${card.name} — ${selected.name} variant (${card.languageName})`, width: 960, sizes: '(max-width: 860px) 80vw, 360px', eager: true }) : ''}
          </div>
          <div class="variant-thumbs" role="group" aria-label="Card variants">${thumbnails}</div>
          ${imageNote}
        </div>
        <div class="detail-info">
          <div class="detail-eyebrow">
            <span>${esc(card.languageShort)} · ${esc(card.languageName)}</span>
            <span>·</span>
            <span>${esc(card.set.name)}${card.set.name !== card.set.englishName ? ` (${esc(card.set.englishName)})` : ''}</span>
            <span>·</span>
            <span>${esc(card.set.era || '')}</span>
          </div>
          <h2 id="modalTitle">${esc(card.name)}${card.name !== card.englishName ? `<span class="english-name">${esc(card.englishName)}</span>` : ''}</h2>
          <div class="detail-badges">
            <span class="detail-badge">${esc(card.number.printed || card.number.short || '—')}</span>
            <span class="detail-badge">${esc(card.rarityLabel || card.rarity || 'No rarity mark')}</span>
            ${card.formGroup !== 'base' ? `<span class="detail-badge">${esc(card.formGroup === 'alolan' ? 'Alolan form' : 'Base + Alolan')}</span>` : ''}
            <span class="detail-badge">${plural(card.variantCount, 'variant', 'variants')}</span>
            <span class="detail-badge${owned ? ' owned' : ''}">${owned ? `✓ ${owned}/${card.variantCount} owned` : 'Not owned yet'}</span>
          </div>
          <dl class="detail-facts">
            <div><dt>Released</dt><dd>${esc(formatDate(card.released.date))}</dd></div>
            <div><dt>Set / product</dt><dd>${setLabel}</dd></div>
            <div><dt>Card number</dt><dd>${esc(card.number.printed || card.number.short || '—')}</dd></div>
            <div><dt>Rarity</dt><dd>${esc(card.rarityLabel || card.rarity || 'No rarity mark')}</dd></div>
            <div><dt>Artist${card.artists.length > 1 ? 's' : ''}</dt><dd>${esc(artists)}</dd></div>
            <div><dt>Species / form</dt><dd>${esc(formName)}</dd></div>
            <div><dt>Set type</dt><dd>${esc(card.set.typeLabel || card.set.type || '—')}${card.set.code ? ` · ${esc(card.set.code)}` : ''}</dd></div>
            <div><dt>Artwork</dt><dd>${esc(card.artworkTitle)} · ${plural(card.artworkCardCount, 'printing', 'printings')} · ${plural(card.artworkLanguageCount, 'language', 'languages')}</dd></div>
            <div><dt>Cardmarket price</dt><dd class="price-fact"${priceFactTitle}>${priceFactHTML}</dd></div>
          </dl>
          <div class="detail-actions">
            <button type="button" class="btn ${selectedOwned ? 'subtle' : 'primary'} small" data-toggle-variant="${esc(selected.key)}">${selectedOwned ? 'Remove selected variant' : 'Mark selected variant owned'}</button>
            <button type="button" class="btn subtle small" data-own-all="${esc(card.key)}" ${allOwned ? 'disabled' : ''}>Own all variants</button>
            <button type="button" class="btn subtle small" data-clear-card="${esc(card.key)}" ${owned ? '' : 'disabled'}>Clear card</button>
            ${marketLinks}
            <a class="btn subtle small" href="${esc(setJsonUrl)}" target="_blank" rel="noopener">Set JSON on CardCorpus ↗</a>
          </div>

          <section class="detail-section">
            <h3>Printings &amp; variants <span class="section-count">${plural(card.variantCount, 'variant', 'variants')}</span></h3>
            <div class="variant-list">${variantRows}</div>
          </section>

          ${xlsxNotes}

          <section class="detail-section">
            <h3>Same artwork <span class="section-count">${plural(card.artworkCardCount, 'printing', 'printings')} · ${plural(card.artworkLanguageCount, 'language', 'languages')}</span></h3>
            <div class="same-art-strip">${sameArt}</div>
          </section>
        </div>
      </div>`;
    if (preserveScroll) panel.scrollTop = scrollTop;
  }

  // ------------------------------------------------------------------
  // All Pokémon — lazy species loading
  // ------------------------------------------------------------------
  const SET_TYPE_LABELS = {
    expansion: 'Expansion', special_expansion: 'Special set', deck: 'Deck', box: 'Box',
    promo: 'Promos', prize: 'Prizes', tie_in: 'Tie-in', energy: 'Energy',
  };
  const DEFAULT_CATALOGS = [
    'english', 'japanese', 'zh-hans', 'korean', 'zh-hant', 'thai', 'indonesian', 'french',
    'german', 'italian', 'spanish', 'portuguese', 'latin-american-spanish', 'dutch', 'russian', 'polish',
  ];
  const TYPE_COLORS = {
    normal: '#8a8a7a', fire: '#e06b3c', water: '#4a90d9', electric: '#d9b31a', grass: '#5ea84a',
    ice: '#63b8c2', fighting: '#b85c3f', poison: '#9b59b6', ground: '#b08a52', flying: '#7d9fd6',
    psychic: '#e0568a', bug: '#7fa63a', rock: '#a8915b', ghost: '#6f5c9c', dragon: '#5b6fd6',
    dark: '#5c5364', steel: '#8296a6', fairy: '#dc7fae',
  };

  function genericLanguageInfo(code) {
    if (!code) return { code: '', name: 'Unknown', short: '??', flag: '🏳️', order: 99 };
    if (languagesByCode.has(code)) return languagesByCode.get(code);
    const extras = {
      ru: { code: 'ru', name: 'Russian', short: 'RU', flag: '🇷🇺', order: 15, catalog: 'russian' },
      pl: { code: 'pl', name: 'Polish', short: 'PL', flag: '🇵🇱', order: 16, catalog: 'polish' },
    };
    const info = extras[code] || { code, name: code, short: code.toUpperCase(), flag: '🏳️', order: 98, catalog: '' };
    languagesByCode.set(code, { ...info, cardCount: 0, variantCount: 0 });
    return languagesByCode.get(code);
  }

  async function ensureSpeciesIndex() {
    if (state.speciesIndex) return state.speciesIndex;
    const res = await fetch('data/pokemon.json');
    if (!res.ok) throw new Error(`Pokémon index returned ${res.status}`);
    state.speciesIndex = await res.json();
    return state.speciesIndex;
  }

  async function ensureSpeciesSets() {
    if (state.speciesSets) return state.speciesSets;
    const res = await fetch('data/sets.json');
    if (!res.ok) throw new Error(`Set index returned ${res.status}`);
    const list = await res.json();
    state.speciesSetList = list;
    state.speciesSets = new Map(list.map((set) => [set.id, set]));
    return state.speciesSets;
  }

  function genericSetInfo(setId) {
    const base = state.speciesSets?.get(setId) || {};
    const catalog = base.catalog || String(setId).split('/')[0] || '';
    const type = base.type || null;
    return {
      id: setId,
      name: base.name || setId,
      englishName: base.englishName || base.name || setId,
      catalog,
      language: base.language || '',
      era: base.era || null,
      type,
      typeLabel: type ? (SET_TYPE_LABELS[type] || type) : null,
      code: base.code || null,
      printedCode: base.printedCode || null,
      printedTotal: base.printedTotal ?? null,
      actualTotal: base.actualTotal ?? null,
      released: base.released || null,
      logo: base.logo || null,
      symbol: base.symbol || null,
      hasMarketplaces: base.hasMarketplaces === true,
    };
  }

  function buildGenericCard(raw, species) {
    const setInfo = genericSetInfo(raw.set);
    const forms = (((raw.species || [])[0] || {}).forms) || [];
    let formGroup = 'base';
    let formLabel = species.name;
    if (forms.length === 1) {
      formGroup = String(forms[0].id);
      formLabel = forms[0].name || species.name;
    } else if (forms.length > 1) {
      formGroup = 'multi';
      formLabel = 'Multiple forms';
    }
    const language = raw.language || setInfo.language || '';
    const lang = genericLanguageInfo(language);
    const front = (raw.picture || {}).front || {};
    const image = front.image || null;
    const painting = raw.painting && typeof raw.painting === 'object' ? raw.painting : null;
    const artworkId = painting?.id || `solo:${raw.set}/${raw.id}`;
    const released = raw.released && typeof raw.released === 'object' ? raw.released : {};
    const date = released.date || setInfo.released || '';
    const sort = released.sort || `${date || '9999-99-99'}.99 ${raw.set} ${raw.id}`;
    const artists = (raw.artists || []).map((a) => (a && a.name) || '').filter(Boolean);
    const setLabel = setInfo.englishName || setInfo.name;
    return {
      key: `${raw.set}|${raw.id}`,
      id: raw.id,
      setId: raw.set,
      dex: species.dex,
      speciesName: species.name,
      formGroup,
      formLabel,
      formNames: forms.length ? forms.map((f) => f.name).filter(Boolean) : [species.name],
      name: raw.name || raw.englishName || species.name,
      englishName: raw.englishName || raw.name || species.name,
      language,
      languageName: lang.name,
      languageShort: lang.short,
      languageFlag: lang.flag,
      languageOrder: lang.order,
      catalog: setInfo.catalog,
      set: setInfo,
      number: raw.number || { short: raw.id },
      rarity: raw.rarity || null,
      rarityLabel: raw.rarity || null,
      cardType: raw.cardType || 'pokemon',
      released: { date, sort },
      credit: raw.credit || artists[0] || null,
      artists,
      artworkId,
      paintingId: painting?.id || null,
      image,
      displayImage: image,
      displayImageSource: image ? 'own' : null,
      displayImageFrom: null,
      watermark: front.watermark || null,
      backImage: (raw.picture?.back?.image) || null,
      oversized: false,
      variants: [],
      variantCount: null,
      defaultVariant: raw.defaultVariant || null,
      xlsxNotes: [],
      finishSummary: [],
      _needsLoad: true,
      _searchFold: '',
      search: [
        raw.name, raw.englishName, setInfo.name, setLabel, setInfo.era || '', setInfo.code || '',
        raw.number?.printed || raw.number?.short || '', raw.rarity || '', lang.name, lang.short,
        forms.map((f) => f.name || '').join(' '), artists.join(' '), species.name,
      ].filter(Boolean).join(' ').toLowerCase(),
    };
  }

  async function loadGenericSpeciesData(dex) {
    await ensureSpeciesIndex();
    const species = state.speciesIndex.find((s) => s.dex === Number(dex));
    if (!species) throw new Error('Pokémon not found in the index.');
    if (speciesDataCache.has(species.dex)) return speciesDataCache.get(species.dex);
    await ensureSpeciesSets();
    const catalogs = Array.isArray(species.catalogs) && species.catalogs.length ? species.catalogs : DEFAULT_CATALOGS;
    const rawByKey = new Map();
    await Promise.all(catalogs.map(async (catalog) => {
      try {
        const res = await fetch(`${API_BASE}pokemon-cards/${catalog}/${species.dex}.json`);
        if (!res.ok) return;
        const data = await res.json();
        const groups = [data.cards || []];
        for (const form of data.forms || []) groups.push(form.cards || []);
        for (const group of groups) {
          for (const raw of group) {
            const key = `${raw.set}|${raw.id}`;
            if (!rawByKey.has(key)) rawByKey.set(key, raw);
          }
        }
      } catch (err) {
        // One unavailable catalog should not fail the whole species.
      }
    }));
    if (!rawByKey.size) throw new Error(`CardCorpus returned no cards for ${species.name}.`);

    const cards = Array.from(rawByKey.values()).map((raw) => buildGenericCard(raw, species));
    cards.sort((a, b) => (a.released.sort || '').localeCompare(b.released.sort || '') || a.key.localeCompare(b.key));
    for (const card of cards) card._searchFold = fold(card.search);

    const byArtwork = new Map();
    for (const card of cards) {
      if (!byArtwork.has(card.artworkId)) byArtwork.set(card.artworkId, []);
      byArtwork.get(card.artworkId).push(card);
    }

    const artworks = [];
    for (const [artworkId, group] of byArtwork) {
      const donor = group.find((c) => c.displayImage) || group[0];
      for (const card of group) {
        if (!card.displayImage && donor.displayImage) {
          card.displayImage = donor.displayImage;
          card.displayImageSource = 'artwork';
          card.displayImageFrom = donor.key;
        }
      }
      const first = group[0];
      const langs = Array.from(new Set(group.map((c) => c.language).filter(Boolean)))
        .sort((a, b) => (genericLanguageInfo(a).order || 99) - (genericLanguageInfo(b).order || 99));
      const setIds = new Set(group.map((c) => c.set.id));
      const rarities = new Set(group.map((c) => rarityValue(c)));
      const finishes = new Set();
      const searchBits = [
        first.englishName, first.name, species.name, first.formLabel,
        first.set.englishName, first.set.name, artworkId,
        ...langs.map((code) => {
          const lang = genericLanguageInfo(code);
          return `${lang.name} ${lang.short} ${lang.code}`;
        }),
        ...group.map((c) => c.search || ''),
      ];
      const artwork = {
        id: artworkId,
        title: first.englishName,
        speciesName: species.name,
        formGroup: first.formGroup,
        formLabel: first.formLabel,
        kind: artworkId.startsWith('solo:') ? 'solo' : 'painting',
        cover: donor.displayImage || null,
        coverKey: donor.key,
        firstYear: (first.released.date || '').slice(0, 4),
        firstSet: first.set.englishName || first.set.name,
        languages: langs,
        languageCount: langs.length,
        cardCount: group.length,
        cardKeys: group.map((c) => c.key),
        dex: species.dex,
        _cards: group,
        _setIds: setIds,
        _finishes: finishes,
        _rarities: rarities,
        _totalVariants: null,
        _sortKey: first.released.sort || first.released.date || '',
        _searchFold: fold(searchBits.join(' ')),
      };
      for (const card of group) {
        card.artworkTitle = artwork.title;
        card.artworkCardCount = artwork.cardCount;
        card.artworkLanguageCount = artwork.languageCount;
      }
      artworks.push(artwork);
    }
    artworks.sort((a, b) => (a._sortKey || '').localeCompare(b._sortKey || '')
      || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));

    for (const card of cards) cardsByKey.set(card.key, card);
    for (const artwork of artworks) artworkLookup.set(artwork.id, artwork);

    const setMap = new Map();
    for (const card of cards) {
      if (!setMap.has(card.set.id)) {
        setMap.set(card.set.id, { ...card.set, cardCount: 0, variantCount: null, languages: new Set() });
      }
      const item = setMap.get(card.set.id);
      item.cardCount += 1;
      item.languages.add(card.language);
    }
    const sets = Array.from(setMap.values()).map((set) => ({
      ...set,
      languages: Array.from(set.languages).sort((a, b) => (genericLanguageInfo(a).order || 99) - (genericLanguageInfo(b).order || 99)),
    })).sort((a, b) => String(a.released || '9999').localeCompare(String(b.released || '9999')) || a.name.localeCompare(b.name));

    const langCounts = new Map();
    for (const artwork of artworks) {
      for (const code of artwork.languages) langCounts.set(code, (langCounts.get(code) || 0) + 1);
    }
    const languages = Array.from(langCounts.entries()).map(([code, count]) => ({
      ...genericLanguageInfo(code),
      cardCount: count,
    })).sort((a, b) => (a.order || 99) - (b.order || 99));

    const formMap = new Map();
    for (const artwork of artworks) {
      if (!formMap.has(artwork.formGroup)) {
        formMap.set(artwork.formGroup, {
          value: artwork.formGroup,
          label: artwork.formGroup === 'base' ? `${species.name} (default)` : artwork.formLabel,
          count: 0,
        });
      }
      formMap.get(artwork.formGroup).count += 1;
    }
    const formGroups = Array.from(formMap.values()).sort((a, b) => {
      if (a.value === 'base') return -1;
      if (b.value === 'base') return 1;
      return a.label.localeCompare(b.label);
    });

    const data = {
      dex: species.dex,
      species,
      cards,
      artworks,
      sets,
      languages,
      formGroups,
      stats: {
        cardCount: cards.length,
        artworkCount: artworks.length,
        languageCount: languages.length,
        setCount: sets.length,
      },
    };
    speciesDataCache.set(species.dex, data);
    return data;
  }

  function priceForCardFromSetPrices(card, priceSets) {
    const variants = priceSets?.[card.set.id]?.[String(card.id)];
    if (!variants) return null;
    const defaultPrice = card.defaultVariant ? variants[card.defaultVariant]?.cardmarket?.price : null;
    if (Number.isFinite(defaultPrice)) return defaultPrice;
    const values = Object.values(variants)
      .map((variant) => variant?.cardmarket?.price)
      .filter(Number.isFinite);
    return values.length ? Math.min(...values) : null;
  }

  async function fetchSpeciesPrices(data, info) {
    const setIds = Array.from(new Set(data.cards
      .filter((card) => card.set.hasMarketplaces !== false)
      .map((card) => card.set.id)
      .filter(Boolean)));
    info.prices = new Map();
    info.day = null;
    for (let index = 0; index < setIds.length; index += PRICE_BATCH_SIZE) {
      const batch = setIds.slice(index, index + PRICE_BATCH_SIZE);
      const res = await fetch(`${PRICES_SETS_URL}?sets=${batch.map((setId) => encodeURIComponent(setId)).join(',')}`);
      if (!res.ok) throw new Error(`Price feed returned ${res.status}`);
      const payload = await res.json();
      if (!info.day && payload.cardmarket?.day) info.day = payload.cardmarket.day;
      const priceSets = payload.sets || {};
      for (const card of data.cards) {
        if (info.prices.has(card.key)) continue;
        const price = priceForCardFromSetPrices(card, priceSets);
        if (Number.isFinite(price)) info.prices.set(card.key, price);
      }
    }
  }

  function ensureSpeciesPrices(data) {
    if (!data) return Promise.resolve(null);
    if (data.priceInfo?.status === 'ready') return Promise.resolve(data.priceInfo);
    if (data._pricePromise) return data._pricePromise;
    const info = data.priceInfo || { status: 'loading', day: null, prices: new Map(), error: null };
    info.status = 'loading';
    info.error = null;
    data.priceInfo = info;
    data._pricePromise = fetchSpeciesPrices(data, info)
      .then(() => { info.status = 'ready'; })
      .catch((err) => {
        info.status = 'error';
        info.error = err?.message || 'Price feed unavailable';
      })
      .then(() => {
        data._pricePromise = null;
        return info;
      });
    return data._pricePromise;
  }

  function maybeLoadSpeciesPrices(data) {
    if (!data || data.priceInfo?.status === 'ready' || data.priceInfo?.status === 'loading') return;
    ensureSpeciesPrices(data).then(() => {
      if (state.view === 'species' && state.speciesData === data) renderSpeciesGallery();
    });
  }

  async function loadVocabulary() {
    if (!vocabPromise) {
      vocabPromise = fetch(`${API_BASE}vocabulary.json`).then((res) => {
        if (!res.ok) throw new Error(`Vocabulary returned ${res.status}`);
        return res.json();
      }).catch((err) => {
        vocabPromise = null;
        throw err;
      });
    }
    return vocabPromise;
  }

  function vocabLabel(vocab, group, code) {
    if (code === null || code === undefined) return null;
    const item = vocab?.[group]?.[String(code)];
    return item?.label || String(code);
  }

  function hydrateGenericCard(card, full, vocab, marketData) {
    const marketCard = marketData && marketData.cards ? marketData.cards[String(card.id)] : null;
    const marketVariants = (marketCard && marketCard.variants) || {};
    const variants = (full.variants || []).map((v) => {
      const front = (v.picture || {}).front || {};
      const distributions = (v.distributions || []).map((d) => ({ id: d.id, name: d.name, category: d.category }));
      const marketProduct = ((marketVariants[String(v.id)] || {}).cardmarket || {}).product;
      const tell = compactTell(v.tell) || vocab?.finish?.[v.finish]?.tell || null;
      const description = compactTell(v.description) || vocab?.role?.[v.role]?.description || null;
      const stamp = v.stamp;
      let stampLabel = null;
      if (Array.isArray(stamp)) stampLabel = stamp.map((s) => vocabLabel(vocab, 'stamp', s)).join(', ');
      else if (stamp !== null && stamp !== undefined) stampLabel = vocabLabel(vocab, 'stamp', stamp);
      return {
        key: `${card.set.id}|${card.id}|${v.id}`,
        id: v.id,
        name: v.name || 'Standard',
        role: v.role || null,
        roleLabel: vocabLabel(vocab, 'role', v.role),
        finish: v.finish || null,
        finishLabel: vocabLabel(vocab, 'finish', v.finish),
        edition: v.edition || null,
        editionLabel: vocabLabel(vocab, 'edition', v.edition),
        stamp: stamp ?? null,
        stampLabel,
        printRun: v.printRun || null,
        serialCode: v.serialCode || null,
        eReaderStrip: v.eReaderStrip || null,
        tell,
        description,
        distributions,
        image: front.image || null,
        imageOf: front.of?.id || null,
        watermark: front.watermark || null,
        default: v.id === (full.defaultVariant || card.defaultVariant),
        imageIsFallback: false,
        cardmarket: Number.isInteger(marketProduct) ? marketProduct : null,
      };
    });
    const fallbackImage = card.displayImage || (full.picture || {}).front?.image || variants.find((v) => v.image)?.image || null;
    for (const variant of variants) {
      if (!variant.image) {
        variant.image = fallbackImage;
        variant.imageIsFallback = true;
      }
    }
    card.variants = variants;
    card.variantCount = variants.length;
    card.defaultVariant = full.defaultVariant || card.defaultVariant;
    card.cardmarket = Array.isArray(marketCard?.cardmarket)
      ? marketCard.cardmarket.filter((p) => Number.isInteger(p))
      : [];
    card.finishSummary = unique(variants.map((v) => v.finishLabel));
    card.image = (full.picture || {}).front?.image || card.image;
    card.displayImage = card.displayImage || (full.picture || {}).front?.image || fallbackImage;
    card.credit = full.credit || card.credit;
    if (Array.isArray(full.artists) && full.artists.length) {
      card.artists = full.artists.map((a) => a.name).filter(Boolean);
    }
    card.rarity = full.rarity ?? card.rarity;
    card.rarityLabel = full.rarity ?? card.rarityLabel;
    card._needsLoad = false;
    card._fullLoaded = true;
    for (const variant of variants) variantsByKey.set(variant.key, { variant, card });
    const artwork = artworkLookup.get(card.artworkId);
    if (artwork) {
      for (const finish of card.finishSummary) if (finish) artwork._finishes.add(finish);
    }
  }

  function compactTell(value) {
    if (typeof value === 'string') return value.trim() || null;
    if (value && typeof value === 'object' && typeof value.text === 'string') return value.text.trim() || null;
    return null;
  }

  function loadMarketplaceFile(setId) {
    if (!setId) return Promise.resolve(null);
    if (marketFileCache.has(setId)) return marketFileCache.get(setId);
    const promise = fetch(`${API_BASE}marketplaces/${setId}.json`)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    marketFileCache.set(setId, promise);
    return promise;
  }

  function loadPriceFile(setId) {
    if (!setId) return Promise.resolve(null);
    if (priceFileCache.has(setId)) return priceFileCache.get(setId);
    const promise = fetch(`${PRICES_BASE}${setId}.json`)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    priceFileCache.set(setId, promise);
    return promise;
  }

  function cardPriceId(card) {
    if (card.id !== undefined && card.id !== null) return String(card.id);
    return String(card.key || '').split('|').slice(1).join('|');
  }

  function ensureCardPriceData(card) {
    if (!card || card._priceLoaded || card._priceLoading) return;
    const setId = card.set?.id;
    const cardId = cardPriceId(card);
    if (!setId || !cardId) return;
    card._priceLoading = true;
    loadPriceFile(setId).then((payload) => {
      card._priceLoading = false;
      card._priceLoaded = true;
      card._priceInfo = payload ? {
        day: payload.day || payload.cardmarket?.day || null,
        variants: payload.cards?.[String(cardId)] || {},
      } : null;
      if (state.activeCardKey === card.key) {
        const modal = $('#cardModal');
        if (modal && !modal.classList.contains('hidden')) renderCardModal(true);
      }
    });
  }

  async function ensureCardLoaded(card) {
    if (!card._needsLoad) return card;
    const setId = card.set.id;
    let setPromise = setFileCache.get(setId);
    if (!setPromise) {
      setPromise = fetch(`${API_BASE}sets/${setId}.json`).then((res) => {
        if (!res.ok) throw new Error(`Set file returned ${res.status}`);
        return res.json();
      });
      setFileCache.set(setId, setPromise);
      setPromise.catch(() => setFileCache.delete(setId));
    }
    const marketPromise = card.set.hasMarketplaces !== false ? loadMarketplaceFile(setId) : Promise.resolve(null);
    const [setData, vocab, marketData] = await Promise.all([setPromise, loadVocabulary(), marketPromise]);
    const full = (setData.cards || []).find((c) => c.id === card.id);
    if (!full) throw new Error('Card was not found in its set file.');
    hydrateGenericCard(card, full, vocab, marketData);
    return card;
  }

  function renderCardModalLoading(card) {
    const content = $('#cardModalContent');
    if (!content) return;
    content.innerHTML = `<div class="card-modal-loading">
      <div class="spinner" aria-hidden="true"></div>
      <h2 id="modalTitle">${esc(card.name)}</h2>
      <p class="muted">Loading printings, variants and tells from CardCorpus…</p>
      <p class="small muted">${esc(card.set.englishName || card.set.name)} · ${esc(card.number.printed || card.number.short || '')} · ${esc(card.languageName)}</p>
    </div>`;
  }

  function renderCardModalError(card, err) {
    const content = $('#cardModalContent');
    if (!content) return;
    content.innerHTML = `<div class="card-modal-loading">
      <h2 id="modalTitle">${esc(card.name)}</h2>
      <p class="muted">Could not load this card’s variant data from CardCorpus.</p>
      <p class="small muted">${esc(err?.message || 'Network error')}</p>
      <div class="editor-actions" style="justify-content:center">
        <button type="button" class="btn primary small" data-retry-card="${esc(card.key)}">Try again</button>
        <a class="btn subtle small" href="https://pokemon.cardcorpus.com/v1/sets/${esc(card.set.id)}.json" target="_blank" rel="noopener">Open set JSON ↗</a>
      </div>
    </div>`;
  }

  function typeBadgeHTML(types) {
    return (types || []).map((type) => {
      const color = TYPE_COLORS[type] || '#7c6f93';
      return `<span class="type-badge" style="background:${color}">${esc(type)}</span>`;
    }).join('');
  }

  function speciesLocalNames(species) {
    const names = species.names || {};
    const picks = [names.ja, names.zh_Hans || names['zh-Hans'], names.fr, names.de, names.es, names.it, names.ko]
      .filter((n) => n && n.toLowerCase() !== species.name.toLowerCase());
    return unique(picks).slice(0, 4);
  }

  function renderSpeciesPicker() {
    const status = $('#speciesPickerStatus');
    const grid = $('#speciesPickerGrid');
    const searchInput = $('#speciesPickerSearch');
    const genSelect = $('#speciesGenerationSelect');
    if (!grid || !state.speciesIndex) return;
    if (searchInput && document.activeElement !== searchInput) searchInput.value = state.speciesSearch;
    if (genSelect && genSelect.options.length <= 1) {
      const gens = Array.from(new Set(state.speciesIndex.map((s) => s.generation).filter(Boolean))).sort((a, b) => a - b);
      genSelect.innerHTML = `<option value="all">All generations</option>` + gens.map((g) => `<option value="${g}">Generation ${g}</option>`).join('');
    }
    if (genSelect) genSelect.value = state.speciesGeneration;
    const tokens = fold(state.speciesSearch).split(/\s+/).filter(Boolean);
    const list = state.speciesIndex.filter((sp) => {
      if (state.speciesGeneration !== 'all' && String(sp.generation) !== String(state.speciesGeneration)) return false;
      if (!tokens.length) return true;
      const blob = fold([
        sp.dex, sp.name, ...(sp.types || []), ...Object.values(sp.names || {}), sp.category || '',
      ].join(' '));
      return tokens.every((token) => blob.includes(token));
    });
    if (status) {
      status.innerHTML = `<strong>${list.length}</strong> ${list.length === 1 ? 'Pokémon' : 'Pokémon'} shown · ${state.speciesIndex.length} in the Pokédex · data loads live from CardCorpus`;
    }
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><strong>No Pokémon found</strong>Try a different name, number or type.</div>`;
      return;
    }
    grid.innerHTML = list.map((sp) => {
      const art = sp.picture ? imageTag(sp.picture, { alt: `${sp.name} artwork`, width: 240, sizes: '130px' }) : '';
      return `<button type="button" class="species-pick-card" data-species-dex="${sp.dex}" aria-label="Open ${esc(sp.name)} (#${sp.dex})">
        <span class="species-pick-art">${art || `<span class="species-pick-placeholder">#${sp.dex}</span>`}</span>
        <span class="species-pick-dex">#${String(sp.dex).padStart(3, '0')}</span>
        <span class="species-pick-name">${esc(sp.name)}</span>
        <span class="species-pick-types">${typeBadgeHTML(sp.types)}</span>
      </button>`;
    }).join('');
  }

  async function openSpecies(dex, opts = {}) {
    await ensureSpeciesIndex();
    const num = Number(dex);
    const species = state.speciesIndex.find((s) => s.dex === num);
    if (!species) {
      state.speciesDex = null;
      state.speciesData = null;
      renderSpeciesView();
      return;
    }
    state.speciesDex = num;
    state.speciesData = speciesDataCache.get(num) || null;
    state.speciesLoading = !state.speciesData;
    state.speciesError = null;
    if (!opts.keepFilters) {
      state.speciesFilters = { q: '', languages: new Set(), form: 'all', set: 'all', rarity: 'all', owned: 'all', sort: 'oldest' };
    }
    if (!opts.skipURL) writeURL();
    renderSpeciesView();
    if (!state.speciesData) {
      try {
        const data = await loadGenericSpeciesData(num);
        if (state.speciesDex !== num) return;
        state.speciesData = data;
        state.speciesLoading = false;
        state.speciesError = null;
        if (state.view === 'species') {
          renderSpeciesView();
          refreshProgress();
          openPendingSpeciesDeepLinks();
        }
      } catch (err) {
        if (state.speciesDex !== num) return;
        state.speciesLoading = false;
        state.speciesError = err?.message || 'Could not load this Pokémon from CardCorpus.';
        if (state.view === 'species') renderSpeciesView();
      }
    } else {
      openPendingSpeciesDeepLinks();
    }
  }

  function openPendingSpeciesDeepLinks() {
    if (state.view !== 'species' || !state.speciesData) return;
    const inSpecies = (artworkId) => state.speciesData.artworks.some((a) => a.id === artworkId);
    if (state.activeArtworkId && inSpecies(state.activeArtworkId) && $('#artworkModal').classList.contains('hidden')) {
      openArtworkModal(state.activeArtworkId, { skipURL: true });
    }
    const card = state.activeCardKey ? cardsByKey.get(state.activeCardKey) : null;
    const cardInSpecies = card && state.speciesData.cards.some((c) => c.key === card.key);
    if (cardInSpecies && $('#cardModal').classList.contains('hidden')) {
      openCardModal(card.key, { skipURL: true, resetScroll: true });
    }
  }

  async function closeSpeciesDetail() {
    closeAllModals({ skipURL: true });
    state.speciesDex = null;
    state.speciesData = null;
    state.speciesLoading = false;
    state.speciesError = null;
    writeURL();
    renderSpeciesView();
    refreshProgress();
  }

  function renderSpeciesView() {
    const pickerPane = $('#speciesPickerPane');
    const detailPane = $('#speciesDetailPane');
    if (!pickerPane || !detailPane) return;
    if (!state.speciesIndex) {
      pickerPane.classList.remove('hidden');
      detailPane.classList.add('hidden');
      const status = $('#speciesPickerStatus');
      const grid = $('#speciesPickerGrid');
      if (status) status.innerHTML = '<span class="muted">Loading the Pokédex…</span>';
      if (grid) grid.innerHTML = '';
      ensureSpeciesIndex().then(() => {
        if (state.view !== 'species') return;
        if (state.speciesDex) {
          const ok = state.speciesIndex.some((s) => s.dex === Number(state.speciesDex));
          if (ok) { openSpecies(state.speciesDex, { skipURL: true }); return; }
          state.speciesDex = null;
        }
        renderSpeciesView();
      }).catch((err) => {
        if (status) status.innerHTML = `<span class="error-state" style="display:inline-flex;padding:10px 14px">Could not load the Pokémon index: ${esc(err?.message || 'unknown error')}</span>`;
      });
      return;
    }
    if (state.speciesDex) {
      const exists = state.speciesIndex.some((s) => s.dex === Number(state.speciesDex));
      if (!exists) {
        state.speciesDex = null;
        state.speciesData = null;
      } else {
        pickerPane.classList.add('hidden');
        detailPane.classList.remove('hidden');
        if (!state.speciesData && !state.speciesLoading && !state.speciesError) {
          openSpecies(state.speciesDex, { skipURL: true });
          return;
        }
        renderSpeciesDetail();
        return;
      }
    }
    pickerPane.classList.remove('hidden');
    detailPane.classList.add('hidden');
    renderSpeciesPicker();
  }

  function renderSpeciesDetail() {
    const profile = $('#speciesProfile');
    const filterPanel = $('#speciesFilterPanel');
    const loading = $('#speciesLoading');
    const error = $('#speciesError');
    const results = $('.results-bar', $('#speciesDetailPane'));
    const grid = $('#speciesGrid');
    if (!profile) return;
    const species = state.speciesData?.species || state.speciesIndex?.find((s) => s.dex === Number(state.speciesDex));
    if (!species) return;
    const data = state.speciesData;
    const names = speciesLocalNames(species);
    const statsHTML = data
      ? `<span class="stat-pill"><strong>${data.stats.artworkCount}</strong>artworks</span>
         <span class="stat-pill"><strong>${data.stats.cardCount}</strong>printings</span>
         <span class="stat-pill"><strong>${data.stats.languageCount}</strong>languages</span>
         <span class="stat-pill"><strong>${data.stats.setCount}</strong>sets</span>`
      : `<span class="stat-pill"><strong>${species.cardCount ?? '—'}</strong>cards catalogued</span>`;
    profile.innerHTML = `<button type="button" class="species-back-btn" data-species-back>← All Pokémon</button>
      <div class="species-profile-card">
        <div class="species-profile-art">${species.picture ? imageTag(species.picture, { alt: `${species.name} artwork`, width: 480, sizes: '180px', eager: true }) : ''}</div>
        <div class="species-profile-info">
          <p class="eyebrow">National Pokédex #${String(species.dex).padStart(3, '0')} · Generation ${species.generation ?? '—'}</p>
          <h2 id="speciesProfileName">${esc(species.name)}</h2>
          ${names.length ? `<p class="species-alt-names">${names.map((n) => esc(n)).join(' · ')}</p>` : ''}
          <p class="species-tagline">${esc(species.category || 'Pokémon')}${species.tagline ? ` — ${esc(species.tagline)}` : ''}</p>
          <div class="species-types">${typeBadgeHTML(species.types)}</div>
          <div class="species-stats-row">${statsHTML}</div>
          <p class="species-source-note">Artwork-first gallery for this species, loaded live from CardCorpus. Languages, sets and printings are grouped by artwork; card variants load when you open a card. Cardmarket price ranges show the lowest–highest trend price in euros across this artwork’s printings that have a listing.</p>
        </div>
      </div>`;

    if (state.speciesLoading) {
      loading?.classList.remove('hidden');
      error?.classList.add('hidden');
      if (results) results.classList.add('hidden');
      if (filterPanel) filterPanel.classList.add('hidden');
      if (grid) grid.innerHTML = '';
      const text = $('#speciesLoadingText');
      if (text) text.textContent = `Loading ${species.name} from CardCorpus…`;
      return;
    }
    if (state.speciesError || !data) {
      loading?.classList.add('hidden');
      if (results) results.classList.add('hidden');
      if (filterPanel) filterPanel.classList.add('hidden');
      if (grid) grid.innerHTML = '';
      if (error) {
        error.innerHTML = `<h3>Could not load ${esc(species.name)}</h3><p>${esc(state.speciesError || 'Unknown error')}</p><div class="editor-actions" style="justify-content:center"><button type="button" class="btn primary small" data-retry-species="${species.dex}">Try again</button><button type="button" class="btn subtle small" data-species-back>Back to all Pokémon</button></div>`;
        error.classList.remove('hidden');
      }
      return;
    }
    loading?.classList.add('hidden');
    error?.classList.add('hidden');
    if (results) results.classList.remove('hidden');
    if (filterPanel) filterPanel.classList.remove('hidden');
    renderSpeciesFilters(data);
    syncSpeciesFilterUI();
    renderSpeciesGallery();
    maybeLoadSpeciesPrices(data);
  }

  function renderSpeciesFilters(data) {
    const langBox = $('#speciesLanguageFilters');
    if (langBox) {
      const parts = [`<button type="button" class="chip" data-species-lang="all">All languages <span class="chip-count">${data.stats.artworkCount}</span></button>`];
      for (const lang of data.languages) {
        parts.push(`<button type="button" class="chip lang-chip" data-species-lang="${esc(lang.code)}" title="${esc(lang.name)}"><span class="flag" aria-hidden="true">${esc(lang.flag)}</span>${esc(lang.name)} <span class="chip-count">${lang.cardCount}</span></button>`);
      }
      langBox.innerHTML = parts.join('');
    }
    const formSelect = $('#speciesFormSelect');
    if (formSelect) {
      formSelect.innerHTML = `<option value="all">All forms (${data.stats.artworkCount})</option>` + data.formGroups.map((fg) => `<option value="${esc(fg.value)}">${esc(fg.label)} (${fg.count})</option>`).join('');
    }
    const raritySelect = $('#speciesRaritySelect');
    if (raritySelect) {
      const counts = new Map();
      for (const artwork of data.artworks) {
        for (const value of artwork._rarities) counts.set(value, (counts.get(value) || 0) + 1);
      }
      const entries = Array.from(counts.entries()).sort((a, b) => {
        if (a[0] === '__none__') return 1;
        if (b[0] === '__none__') return -1;
        return b[1] - a[1] || rarityLabel(a[0]).localeCompare(rarityLabel(b[0]));
      });
      raritySelect.innerHTML = `<option value="all">All rarities</option>` + entries.map(([value, count]) => `<option value="${esc(value)}">${esc(rarityLabel(value))} (${count})</option>`).join('');
    }
    const setSelect = $('#speciesSetSelect');
    if (setSelect) {
      const setArtCounts = new Map();
      for (const artwork of data.artworks) {
        for (const setId of artwork._setIds) setArtCounts.set(setId, (setArtCounts.get(setId) || 0) + 1);
      }
      const groups = new Map();
      for (const set of data.sets) {
        const code = set.language || '';
        const lang = code ? genericLanguageInfo(code) : null;
        const key = lang ? lang.code : (set.catalog || 'other');
        if (!groups.has(key)) groups.set(key, { order: lang ? lang.order : 99, name: lang ? lang.name : (set.catalog || 'Other'), items: [] });
        groups.get(key).items.push(set);
      }
      const ordered = Array.from(groups.values()).sort((a, b) => a.order - b.order);
      setSelect.innerHTML = `<option value="all">All sets &amp; products (${data.sets.length})</option>` + ordered.map((group) => {
        group.items.sort((a, b) => (a.englishName || a.name || '').localeCompare(b.englishName || b.name || '') || String(a.released || '').localeCompare(String(b.released || '')));
        const options = group.items.map((set) => {
          const name = set.englishName || set.name;
          const year = set.released ? set.released.slice(0, 4) : '—';
          const count = setArtCounts.get(set.id) || 0;
          return `<option value="${esc(set.id)}" title="${esc(set.name)}">${esc(name)} · ${esc(year)} (${count} ${count === 1 ? 'artwork' : 'artworks'})</option>`;
        }).join('');
        return `<optgroup label="${esc(group.name)} (${group.items.length})">${options}</optgroup>`;
      }).join('');
    }
    const ownedSelect = $('#speciesOwnedSelect');
    if (ownedSelect) ownedSelect.value = state.speciesFilters.owned;
    const sortSelect = $('#speciesSortSelect');
    if (sortSelect) sortSelect.value = state.speciesFilters.sort;
  }

  function syncSpeciesFilterUI() {
    const f = state.speciesFilters;
    const searchInput = $('#speciesSearchInput');
    if (searchInput && document.activeElement !== searchInput) searchInput.value = f.q;
    const clear = $('#speciesClearSearch');
    if (clear) clear.classList.toggle('hidden', !f.q);
    const sortSelect = $('#speciesSortSelect');
    if (sortSelect) sortSelect.value = f.sort;
    const formSelect = $('#speciesFormSelect');
    if (formSelect) formSelect.value = f.form;
    const raritySelect = $('#speciesRaritySelect');
    if (raritySelect) raritySelect.value = f.rarity;
    const ownedSelect = $('#speciesOwnedSelect');
    if (ownedSelect) ownedSelect.value = f.owned;
    const setSelect = $('#speciesSetSelect');
    if (setSelect) setSelect.value = f.set;
    $$('#speciesLanguageFilters .chip').forEach((chip) => {
      const code = chip.dataset.speciesLang;
      const active = code === 'all' ? f.languages.size === 0 : f.languages.has(code);
      chip.classList.toggle('is-active', active);
    });
  }

  function resetSpeciesFilters() {
    state.speciesFilters = { q: '', languages: new Set(), form: 'all', set: 'all', rarity: 'all', owned: 'all', sort: 'oldest' };
    syncSpeciesFilterUI();
    renderSpeciesGallery();
  }

  function filterSpeciesArtworks(data) {
    const f = state.speciesFilters;
    const tokens = fold(f.q).split(/\s+/).filter(Boolean);
    const list = data.artworks.filter((artwork) => {
      if (f.languages.size && !artwork.languages.some((code) => f.languages.has(code))) return false;
      if (f.form !== 'all' && artwork.formGroup !== f.form) return false;
      if (f.set !== 'all' && !artwork._setIds.has(f.set)) return false;
      if (f.rarity !== 'all' && !artwork._rarities.has(f.rarity)) return false;
      if (f.owned === 'owned' && !isArtworkOwned(artwork)) return false;
      if (f.owned === 'missing' && isArtworkOwned(artwork)) return false;
      if (tokens.length && !tokens.every((token) => artwork._searchFold.includes(token))) return false;
      return true;
    });
    const byOldest = (a, b) => (a._sortKey || '').localeCompare(b._sortKey || '')
      || a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
    const comparators = {
      oldest: byOldest,
      newest: (a, b) => byOldest(b, a),
      name: (a, b) => a.title.localeCompare(b.title) || byOldest(a, b),
      printings: (a, b) => (b.cardCount - a.cardCount) || (b.languageCount - a.languageCount) || byOldest(a, b),
      languages: (a, b) => (b.languageCount - a.languageCount) || (b.cardCount - a.cardCount) || byOldest(a, b),
    };
    list.sort(comparators[f.sort] || byOldest);
    return list;
  }

  function speciesArtworkPriceRange(artwork, priceInfo) {
    if (!priceInfo || priceInfo.status !== 'ready') return null;
    const values = [];
    for (const card of artwork._cards || []) {
      const price = priceInfo.prices.get(card.key);
      if (Number.isFinite(price)) values.push(price);
    }
    if (!values.length) return { min: null, max: null, count: 0 };
    return { min: Math.min(...values), max: Math.max(...values), count: values.length };
  }

  function speciesArtworkPriceHTML(artwork) {
    const info = state.speciesData?.priceInfo;
    if (!info) return '';
    if (info.status === 'loading') {
      return `<span class="artwork-price is-loading"><span class="artwork-price-label">Cardmarket</span><span class="artwork-price-value">…</span></span>`;
    }
    if (info.status !== 'ready') return '';
    const range = speciesArtworkPriceRange(artwork, info);
    if (!range || !range.count) {
      return `<span class="artwork-price is-empty" title="No Cardmarket price is listed for this artwork's printings yet"><span class="artwork-price-label">Cardmarket</span><span class="artwork-price-value">—</span></span>`;
    }
    const value = range.min === range.max
      ? formatPriceEur(range.min)
      : `${formatPriceEur(range.min)} – ${formatPriceEur(range.max)}`;
    const day = info.day ? ` · ${formatDate(info.day)}` : '';
    const title = `Cardmarket trend price across ${plural(range.count, 'priced printing', 'priced printings')} for this artwork, in euros${day}`;
    return `<span class="artwork-price" title="${esc(title)}"><span class="artwork-price-label">Cardmarket</span><span class="artwork-price-value">${esc(value)}</span></span>`;
  }

  function speciesArtworkTileHTML(artwork) {
    const owned = artworkOwnedCount(artwork);
    const total = artwork._totalVariants || null;
    const formTag = artwork.formGroup !== 'base'
      ? `<span class="mini-tag ${/alolan/i.test(artwork.formLabel || '') ? 'alolan' : ''}">${esc(artwork.formLabel || artwork.formGroup)}</span>`
      : '';
    const langs = artwork.languages.map((code) => genericLanguageInfo(code)).filter(Boolean);
    const activeLangs = state.speciesFilters.languages;
    const langButtons = langs.map((lang) => `<button type="button" class="lang-code-btn${activeLangs.has(lang.code) ? ' is-active' : ''}" data-open-artwork="${esc(artwork.id)}" data-artwork-lang="${esc(lang.code)}" title="${esc(lang.name)} — show printings in ${esc(lang.name)}" aria-label="Show ${esc(artwork.title)} printings in ${esc(lang.name)}">${esc(lang.short)}</button>`).join('');
    const cover = artwork.cover ? imageTag(artwork.cover, { alt: `${artwork.title} artwork`, width: 480, sizes: '(max-width: 620px) 45vw, 200px' }) : '';
    return `<article class="artwork-card gallery-artwork" data-artwork-id="${esc(artwork.id)}">
      <button type="button" class="artwork-open" data-open-artwork="${esc(artwork.id)}" aria-label="Open artwork ${esc(artwork.title)} — ${plural(artwork.cardCount, 'printing', 'printings')} in ${plural(artwork.languageCount, 'language', 'languages')}">
        <span class="artwork-cover">
          ${cover}
          ${owned ? `<span class="artwork-owned">✓ ${owned}${total ? `/${total}` : ''} owned</span>` : ''}
          <span class="artwork-count">${plural(artwork.cardCount, 'printing', 'printings')}</span>
        </span>
        <span class="artwork-meta">
          <span class="artwork-title-row"><span class="artwork-title">${esc(artwork.title)}</span>${formTag}</span>
          <span class="artwork-sub">${esc(artwork.firstSet || '')} · ${esc(artwork.firstYear || '—')}</span>
          ${speciesArtworkPriceHTML(artwork)}
        </span>
      </button>
      <div class="artwork-langs">
        <span class="artwork-langs-label">${plural(artwork.languageCount, 'language', 'languages')}</span>
        <div class="artwork-lang-list">${langButtons}</div>
      </div>
    </article>`;
  }

  function renderSpeciesGallery() {
    const data = state.speciesData;
    const grid = $('#speciesGrid');
    const resultCount = $('#speciesResultCount');
    const toggleOwnedBtn = $('#speciesToggleOwnedBtn');
    if (!data || !grid) return;
    const list = filterSpeciesArtworks(data);
    const totalPrintings = list.reduce((n, a) => n + a.cardCount, 0);
    const hasFilters = !!(state.speciesFilters.q || state.speciesFilters.languages.size || state.speciesFilters.form !== 'all'
      || state.speciesFilters.set !== 'all' || state.speciesFilters.rarity !== 'all' || state.speciesFilters.owned !== 'all');
    if (resultCount) {
      resultCount.innerHTML = list.length
        ? `<strong>${list.length}</strong> ${list.length === 1 ? 'artwork' : 'artworks'} · ${totalPrintings} printings${hasFilters ? ' match your filters' : ` in ${plural(data.stats.languageCount, 'language', 'languages')}`}`
        : 'No artworks match your filters';
    }
    if (toggleOwnedBtn) {
      toggleOwnedBtn.hidden = false;
      toggleOwnedBtn.textContent = state.speciesFilters.owned === 'owned' ? 'Show all artworks' : 'Show owned only';
    }
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state"><strong>No artwork found</strong>Try a different search or reset the filters.<br><button type="button" class="btn primary small" data-clear-species-filters style="margin-top:14px">Reset filters</button></div>`;
      return;
    }
    grid.innerHTML = list.map(speciesArtworkTileHTML).join('');
  }

  // ------------------------------------------------------------------
  // Story binder
  // ------------------------------------------------------------------
  function defaultBinderPages() {
    const art = (artworkId, language, caption) => ({ kind: 'artwork', artworkId, language: language || '', caption: caption || '' });
    const note = (title, body) => ({ kind: 'note', title, body });
    const support = (title, body) => ({ kind: 'supporting', title, body });
    return [
      {
        id: 'cover-slime-grime-muk',
        title: 'Slime, Grime & Muk',
        subtitle: 'Cover · a storybook binder in ten pages',
        pockets: [
          note('Slime, Grime & Muk', 'A ten-page storybook binder about Grimer and Muk — every artwork once, plus room for the lore, the hunt and the weird little details.'),
          art('grimer-7wzj', 'en', 'Fossil Grimer · 1997'),
          note('How to use this binder', 'Each page is a story beat. Read it front to back, or just enjoy the art. Swap pockets, replace slots and delete pages freely — the binder is yours.'),
          art('muk-55by', 'en', 'Fossil Muk · 1997'),
          note('The core two', 'Grimer and Muk are the whole point. Every art in the archive lives in these pages; the inserts are just breathing room.'),
          art('grimer-m3ki', 'en', '151 Grimer · 2023'),
          support('Photo slot', 'Toxic barrel, factory pipe or moonlit alley — a mood-setting print goes here.'),
          art('muk-cmsu', 'en', '151 Muk · 2023'),
          support('Supporting card', 'Koffing, Weezing or Garbodor — pick a poison-type friend to open the story.'),
        ],
      },
      {
        id: 'origin-of-sludge',
        title: 'The Origin of Sludge',
        subtitle: 'Grimer · 1997–2004 · the early arts',
        pockets: [
          art('grimer-vski', 'en', 'Team Rocket · 1997'),
          art('solo:japanese/vending-sheet-2/no-088', 'ja', 'Vending Sheet 2 · 1998 (JP)'),
          note('Chapter One', 'Grimer crawls out of factory runoff: a Pokémon that turns pollution into personality. The story starts in the sludge.'),
          art('koga-s-grimer-zafr', 'en', "Koga's Grimer · 1999"),
          art('solo:english/legendary-collection/78', 'en', 'Legendary Collection · 2002'),
          art('grimer-80at', 'en', 'Aquapolis · 2002'),
          support('Photo slot', 'Toxic runoff or an industrial alley to ground the early-art page.'),
          art('grimer-v99k', 'en', 'EX Dragon · 2003'),
          art('grimer-6cow', 'en', 'EX Team Rocket Returns · 2004'),
        ],
      },
      {
        id: 'hazard-arrives',
        title: 'The Hazard Arrives',
        subtitle: 'Muk · 1997–2005 · classic Muk takes over',
        pockets: [
          art('dark-muk-eilm', 'en', 'Dark Muk · Team Rocket 1997'),
          note('Chapter Two', 'Muk is the payoff: a walking toxic spill with a grin. Classic Fossil horror, Dark Muk attitude and the first Muk ex all land here.'),
          art('koga-s-muk-un4z', 'en', "Koga's Muk · 1999"),
          art('muk-yybt', 'en', 'Muk · Aquapolis 2002'),
          art('muk-ex-gcwk', 'en', 'Muk ex · EX Dragon 2003'),
          support('Supporting card', 'Weezing or Koffing — show the poison-type family tree.'),
          note('Toxic friendship', "Grimer and Muk aren't villains. They're just trying to exist in a world that keeps leaving barrels around."),
          art('dark-muk-cnol', 'en', 'Dark Muk · EX TRR 2004'),
          art('muk-e9o5', 'en', 'Muk · EX Legend Maker 2005'),
        ],
      },
      {
        id: 'slime-through-eras',
        title: 'Slime Through the Eras',
        subtitle: 'Grimer · 2005–2015 · EX to Double Crisis',
        pockets: [
          art('grimer-ca5v', 'en', 'EX Legend Maker · 2005'),
          art('grimer-2oq0', 'en', 'Secret Wonders · 2007'),
          art('grimer-i3dt', 'en', 'Platinum · 2008'),
          support('Photo slot', 'A city sewer or alley photo — the mid-2000s Grimer are street creatures.'),
          art('grimer-zomm', 'en', 'Undaunted · 2010'),
          art('grimer-bqo9', 'en', 'Next Destinies · 2011'),
          art('grimer-njia', 'en', 'Plasma Freeze · 2012'),
          note('Era note', 'Mid-era Grimer bounced between holos, reverse holos and commons. Pick the finish that matches the art rather than chasing every version.'),
          art('team-aqua-s-grimer-f6qx', 'en', "Team Aqua's Grimer · 2015"),
        ],
      },
      {
        id: 'modern-grimer',
        title: 'Modern Grimer',
        subtitle: 'Grimer · 2016–2022 · Alolan forms & holo-era returns',
        pockets: [
          art('alolan-grimer-1goc', 'en', 'Alolan Grimer · Sun & Moon 2016'),
          art('alolan-grimer-xucg', 'en', 'Alolan Grimer · Burning Shadows 2017'),
          note('Modern Grimer', 'Alola gave Grimer rainbow teeth and a whole new palette. The modern era mixes bright Alolan arts with the calm, iconic Kanto Grimer.'),
          art('alolan-grimer-ynd9', 'en', 'Alolan Grimer · Team Up 2018'),
          art('grimer-bvu4', 'en', 'Grimer · Team Up 2018'),
          art('alolan-grimer-dxbr', 'en', 'Alolan Grimer · Unified Minds 2019'),
          art('alolan-grimer-q8zt', 'en', 'Alolan Grimer · Cosmic Eclipse 2019'),
          art('grimer-tbvf', 'en', 'Grimer · Darkness Ablaze 2020'),
          art('grimer-k59y', 'en', 'Grimer · Brilliant Stars 2022'),
        ],
      },
      {
        id: 'muk-modern-era',
        title: 'Muk in the Modern Era',
        subtitle: 'Muk · 2007–2018 · holos, Team Aqua & Alolan Muk',
        pockets: [
          art('muk-kqg8', 'en', 'Muk · Secret Wonders 2007'),
          art('muk-d2no', 'en', 'Muk · Platinum 2008'),
          support('Supporting card', 'Garbodor or Trubbish — modern trash Pokémon unite.'),
          art('muk-2k1g', 'en', 'Muk · Undaunted 2010'),
          art('muk-zmpy', 'en', 'Muk · Next Destinies 2011'),
          art('muk-z5q0', 'en', 'Muk · Plasma Freeze 2012'),
          note('Holo era', 'From Secret Wonders to Plasma Freeze, Muk mostly lurked in the rare slot. These arts are easy to overlook and great in a binder.'),
          art('team-aqua-s-muk-rbxz', 'en', "Team Aqua's Muk · 2015"),
          art('alolan-muk-3qp5', 'en', 'Alolan Muk · Sun & Moon 2016'),
        ],
      },
      {
        id: 'gx-tag-team-era',
        title: 'The GX & Tag Team Era',
        subtitle: 'Alolan Muk-GX, rainbows and Muk & Alolan Muk-GX',
        pockets: [
          art('alolan-muk-gx-aabu', 'en', 'Alolan Muk-GX · 2017'),
          art('alolan-muk-gx-dsrs', 'en', 'Alolan Muk-GX full art · 2017'),
          art('alolan-muk-gx-hxk0', 'en', 'Alolan Muk-GX rainbow · 2017'),
          art('alolan-muk-0iy7', 'en', 'Alolan Muk · Team Up 2018'),
          note('GX era', 'Alolan Muk-GX brought full arts, rainbows and Tag Team cards. This is the flashiest Muk era — and the easiest place to blow a budget.'),
          art('alolan-muk-5um2', 'en', 'Alolan Muk · Cosmic Eclipse 2019'),
          art('muk-alolan-muk-gx-9tdf', 'en', 'Alt art · Unbroken Bonds 2019'),
          art('muk-alolan-muk-gx-njj8', 'en', 'Full art · Unbroken Bonds 2019'),
          art('muk-alolan-muk-gx-zizm', 'en', 'Muk & Alolan Muk-GX · 61/214'),
        ],
      },
      {
        id: 'rocket-returns',
        title: 'Rocket Returns',
        subtitle: 'Modern chases, Team Rocket & the 2020s',
        pockets: [
          art('grimer-7jnm', 'en', 'Grimer · Scarlet & Violet 2023'),
          note('Modern era', "Scarlet & Violet kept Grimer simple and gave Muk some of its best modern arts. Then Team Rocket returned with brand-new versions of both."),
          art('team-rocket-s-grimer-vlsk', 'en', "Team Rocket's Grimer · 2025"),
          art('muk-s0cg', 'en', 'Muk · Team Up 2019'),
          art('muk-dfih', 'en', 'Muk · Darkness Ablaze 2020'),
          art('muk-4swg', 'en', 'Muk · Brilliant Stars 2022'),
          note('Chase note', 'Modern arts are easy to find in multiple finishes. Choose a favourite page and let the rest be trade bait.'),
          support('Supporting card', 'Team Rocket Grunt or a Rocket logo card to close the Rocket mini-story.'),
          support('Photo slot', 'A neon city or Rocket hideout photo to match the 2020s art.'),
        ],
      },
      {
        id: 'world-tour',
        title: 'The World Tour',
        subtitle: 'Languages, finishes & your own variant rules',
        pockets: [
          note('Same art, every language', 'Pick one favourite art and collect the languages that mean something to you. Use the support slots below to plan your own world tour.'),
          art('muk-fgkg', 'en', 'Muk · Scarlet & Violet 2023 — EN'),
          support('Language slot · JP', 'Japanese printing goes here — same art, different back and wording.'),
          support('Language slot · FR', 'French printing goes here.'),
          support('Language slot · DE', 'German printing goes here.'),
          note('Finish rules', 'Holo, reverse holo, Poké Ball pattern, Master Ball pattern — chase only the finishes you actually enjoy seeing side by side.'),
          art('muk-alolan-muk-gx-z5df', 'en', 'Muk & Alolan Muk-GX rainbow · 220/214'),
          support('Language slot · KO', 'Korean printing goes here.'),
          support('Language tips', 'CardCorpus language chips show every available language for each art. Plan first, buy later.'),
        ],
      },
      {
        id: 'full-circle',
        title: 'Full Circle',
        subtitle: 'Finale · house rules and the last Muk',
        pockets: [
          note('House rules', 'Collect one copy of each illustration. Add languages or finishes only when they spark joy. Skip anything that breaks the budget or the fun.'),
          support('Supporting card', 'Koffing, Weezing or Garbodor — the poison-type family closes the binder.'),
          note('Trading page', 'Leave a few pockets loose for trades, upgrades and gifted cards. A binder should breathe.'),
          support('Final photo slot', 'A toxic sunset, a slime sticker or a photo of your favourite card goes here.'),
          art('team-rocket-s-muk-s6iy', 'en', "Team Rocket's Muk · Destined Rivals 2025"),
          note('Thanks for reading', 'Every Grimer and Muk art lives in these ten pages now. Rearrange, rewrite and make it feel like your collection.'),
          support('Wishlist slot', 'Your next chase card goes here.'),
          note('Full circle', 'From Fossil in 1997 to Destined Rivals in 2025 — the slime never really left. It just got better art.'),
          support('Wildcard slot', 'A favourite non-Grimer card, an artist signature or a custom insert.'),
        ],
      },
    ];
  }

  function emptyBinderPocket() {
    return { kind: 'supporting', title: 'Open pocket', body: 'Click to add artwork, a story note or a supporting slot.' };
  }

  function sanitizeBinderPocket(raw) {
    if (!raw || typeof raw !== 'object') return emptyBinderPocket();
    const kind = ['artwork', 'note', 'supporting'].includes(raw.kind) ? raw.kind : 'supporting';
    if (kind === 'artwork') {
      const artwork = artworks.find((a) => a.id === raw.artworkId);
      if (artwork) {
        const language = typeof raw.language === 'string' && artwork.languages.includes(raw.language) ? raw.language : '';
        return {
          kind: 'artwork',
          artworkId: artwork.id,
          language,
          caption: String(raw.caption ?? '').slice(0, 140),
        };
      }
      return {
        kind: 'supporting',
        title: String(raw.title || raw.caption || 'Supporting slot').slice(0, 80),
        body: String(raw.body || '').slice(0, 400),
      };
    }
    return {
      kind,
      title: String(raw.title ?? (kind === 'note' ? 'Story note' : 'Supporting slot')).slice(0, 80),
      body: String(raw.body ?? '').slice(0, 400),
    };
  }

  function sanitizeBinder(raw) {
    if (!raw || !Array.isArray(raw.pages) || !raw.pages.length) return { pages: defaultBinderPages() };
    const pages = raw.pages.slice(0, 24).map((page, pi) => {
      const pocketsRaw = Array.isArray(page?.pockets) ? page.pockets : [];
      const pockets = Array.from({ length: 9 }, (_, i) => sanitizeBinderPocket(pocketsRaw[i]));
      return {
        id: typeof page?.id === 'string' && page.id ? page.id.slice(0, 60) : `page-${Date.now().toString(36)}-${pi}`,
        title: String(page?.title ?? `Page ${pi + 1}`).slice(0, 120),
        subtitle: String(page?.subtitle ?? '').slice(0, 240),
        pockets,
      };
    });
    return { pages };
  }

  function loadBinder() {
    try {
      const raw = localStorage.getItem(STORAGE_BINDER);
      if (!raw) return { pages: defaultBinderPages() };
      return sanitizeBinder(JSON.parse(raw));
    } catch (err) {
      return { pages: defaultBinderPages() };
    }
  }

  function saveBinder() {
    try {
      localStorage.setItem(STORAGE_BINDER, JSON.stringify(state.binder));
    } catch (err) {
      toast('Browser storage is unavailable — binder changes may not persist.');
    }
  }

  function resolvePocketArtwork(pocket) {
    const artwork = artworks.find((a) => a.id === pocket.artworkId);
    if (!artwork) return null;
    let card = null;
    if (pocket.language) {
      const matches = artwork._cards.filter((c) => c.language === pocket.language)
        .sort((a, b) => (a.released.sort || '').localeCompare(b.released.sort || '') || a.key.localeCompare(b.key));
      card = matches[0] || null;
    }
    if (!card) card = cardsByKey.get(artwork.coverKey) || artwork._cards[0] || null;
    const image = card?.displayImage || artwork.cover;
    const caption = pocket.caption || (card ? `${artwork.title} · ${card.languageShort}` : artwork.title);
    return {
      artwork,
      card,
      image,
      langShort: card?.languageShort || '',
      caption,
    };
  }

  function binderPocketInner(pocket) {
    if (pocket.kind === 'artwork') {
      const resolved = resolvePocketArtwork(pocket);
      if (resolved && resolved.image) {
        return `<span class="pocket-art">${imageTag(resolved.image, { alt: `${resolved.artwork.title} artwork`, width: 480, sizes: '(max-width: 620px) 30vw, 150px' })}</span>
          ${resolved.langShort ? `<span class="pocket-lang">${esc(resolved.langShort)}</span>` : ''}
          <span class="pocket-caption">${esc(resolved.caption)}</span>`;
      }
      return `<span class="pocket-placeholder"><span class="placeholder-icon" aria-hidden="true">＋</span><span class="pocket-placeholder-title">Artwork missing</span><span class="pocket-placeholder-body">Click to pick an artwork.</span></span>`;
    }
    if (pocket.kind === 'note') {
      return `<span class="pocket-note">
        <span class="pocket-note-title">${esc(pocket.title || 'Story note')}</span>
        <span class="pocket-note-body">${esc(pocket.body || '')}</span>
      </span>`;
    }
    return `<span class="pocket-placeholder">
      <span class="placeholder-icon" aria-hidden="true">＋</span>
      <span class="pocket-placeholder-title">${esc(pocket.title || 'Supporting slot')}</span>
      <span class="pocket-placeholder-body">${esc(pocket.body || '')}</span>
    </span>`;
  }

  function renderBinder() {
    const container = $('#binderPages');
    if (!container || !state.binder) return;
    container.innerHTML = state.binder.pages.map((page, pageIndex) => {
      const pockets = page.pockets.map((pocket, pocketIndex) => `<button type="button" class="binder-pocket" draggable="true" data-page-id="${esc(page.id)}" data-pocket-index="${pocketIndex}" aria-label="Edit pocket ${pocketIndex + 1} on ${esc(page.title)}">
        ${binderPocketInner(pocket)}
      </button>`).join('');
      return `<article class="binder-page" data-page-id="${esc(page.id)}">
        <div class="binder-page-head">
          <div>
            <p class="binder-page-kicker">Page ${pageIndex + 1} / ${state.binder.pages.length}</p>
            <h3>${esc(page.title)}</h3>
            ${page.subtitle ? `<p>${esc(page.subtitle)}</p>` : ''}
          </div>
          <div class="binder-page-actions">
            <button type="button" class="binder-icon-btn" data-edit-page="${esc(page.id)}" title="Edit page title" aria-label="Edit page ${pageIndex + 1} title">✎</button>
            <button type="button" class="binder-icon-btn danger" data-remove-page="${esc(page.id)}" title="Remove page" aria-label="Remove page ${pageIndex + 1}" ${state.binder.pages.length <= 1 ? 'disabled' : ''}>×</button>
          </div>
        </div>
        <div class="binder-grid">${pockets}</div>
      </article>`;
    }).join('');
    renderBinderCoverage();
  }

  function renderBinderCoverage() {
    const box = $('#binderCoverage');
    if (!box || !state.binder) return;
    const usedIds = new Set();
    for (const page of state.binder.pages) {
      for (const pocket of page.pockets) {
        if (pocket.kind === 'artwork' && artworks.some((a) => a.id === pocket.artworkId)) usedIds.add(pocket.artworkId);
      }
    }
    const sorted = artworks.slice().sort((a, b) => (a.dex - b.dex)
      || (a._sortKey || '').localeCompare(b._sortKey || '')
      || a.title.localeCompare(b.title));
    const missing = sorted.filter((a) => !usedIds.has(a.id));
    const usedCount = sorted.length - missing.length;
    const pill = missing.length
      ? `<span class="coverage-pill is-warn">⚠ ${usedCount} / ${sorted.length} artworks used · ${missing.length} missing</span>`
      : `<span class="coverage-pill is-ok">✓ Art coverage: ${usedCount} / ${sorted.length} artworks used — every art is in this binder</span>`;
    const items = sorted.map((a) => {
      const used = usedIds.has(a.id);
      return `<span class="coverage-item ${used ? 'is-used' : 'is-missing'}"><span class="coverage-mark">${used ? '✓' : '○'}</span>${esc(a.title)} <span class="coverage-meta">· ${esc(a.firstSet || '')} (${esc(a.firstYear || '—')})</span></span>`;
    }).join('');
    box.innerHTML = `<div class="coverage-summary">
      ${pill}
      <details class="coverage-details">
        <summary>See all ${sorted.length} artworks</summary>
        <div class="coverage-grid">${items}</div>
      </details>
    </div>`;
  }

  function openPocketEditor(pageId, index) {
    const page = state.binder?.pages.find((p) => p.id === pageId);
    if (!page || !page.pockets[index]) return;
    state.editingPocket = { pageId, index };
    state.pocketDraft = JSON.parse(JSON.stringify(page.pockets[index]));
    if (!state.pocketDraft.kind) state.pocketDraft.kind = 'artwork';
    if (state.pocketDraft.kind === 'artwork' && !state.pocketDraft.artworkId) state.pocketDraft.artworkId = artworks[0]?.id || '';
    showModal($('#pocketModal'));
    renderPocketEditorForm();
  }

  function syncPocketDraftFromForm() {
    if (!state.pocketDraft) return;
    const kindEl = $('#pocketKind');
    if (!kindEl) return;
    state.pocketDraft.kind = kindEl.value;
    const artSel = $('#pocketArtwork');
    if (artSel) state.pocketDraft.artworkId = artSel.value;
    const langSel = $('#pocketLang');
    if (langSel) state.pocketDraft.language = langSel.value;
    const captionEl = $('#pocketCaption');
    if (captionEl) state.pocketDraft.caption = captionEl.value.trim();
    const titleEl = $('#pocketTitle');
    if (titleEl) state.pocketDraft.title = titleEl.value.trim();
    const bodyEl = $('#pocketBody');
    if (bodyEl) state.pocketDraft.body = bodyEl.value.trim();
  }

  function updatePocketEditorSections() {
    const kind = $('#pocketKind')?.value || 'artwork';
    const artFields = $('#pocketArtworkFields');
    const textFields = $('#pocketTextFields');
    if (artFields) artFields.classList.toggle('hidden', kind !== 'artwork');
    if (textFields) textFields.classList.toggle('hidden', kind === 'artwork');
    const titleLabel = $('#pocketTitleLabel');
    const bodyLabel = $('#pocketBodyLabel');
    if (kind === 'note') {
      if (titleLabel) titleLabel.textContent = 'Heading';
      if (bodyLabel) bodyLabel.textContent = 'Story text';
    } else {
      if (titleLabel) titleLabel.textContent = 'Slot heading';
      if (bodyLabel) bodyLabel.textContent = 'What goes here?';
    }
    const openArtworkBtn = $('#pocketOpenArtworkBtn');
    if (openArtworkBtn) openArtworkBtn.classList.toggle('hidden', kind !== 'artwork');
  }

  function populatePocketLanguageSelect() {
    const artSel = $('#pocketArtwork');
    const langSel = $('#pocketLang');
    if (!artSel || !langSel) return;
    const artwork = artworks.find((a) => a.id === artSel.value);
    const current = state.pocketDraft?.language || '';
    const langs = artwork ? artwork.languages.map((code) => languagesByCode.get(code)).filter(Boolean) : [];
    const fallbackLabel = artwork ? (cardsByKey.get(artwork.coverKey)?.languageShort || 'default') : 'default';
    langSel.innerHTML = `<option value="">Earliest printing (${esc(fallbackLabel)})</option>` + langs.map((lang) => `<option value="${esc(lang.code)}" ${current === lang.code ? 'selected' : ''}>${esc(lang.short)} · ${esc(lang.name)}</option>`).join('');
    if (current && !langs.some((l) => l.code === current)) langSel.value = '';
  }

  function renderPocketEditorForm() {
    const content = $('#pocketModalContent');
    if (!content || !state.pocketDraft || !state.editingPocket) return;
    const page = state.binder?.pages.find((p) => p.id === state.editingPocket.pageId);
    if (!page) return;
    const draft = state.pocketDraft;
    const sortedArts = artworks.slice().sort((a, b) => (a.dex - b.dex) || a.title.localeCompare(b.title) || (a.firstYear || '').localeCompare(b.firstYear || '') || a.id.localeCompare(b.id));
    const makeOptions = (list) => list.map((art) => `<option value="${esc(art.id)}" ${draft.artworkId === art.id ? 'selected' : ''}>${esc(art.title)} · ${esc(art.firstSet || '')} (${esc(art.firstYear || '—')})</option>`).join('');
    const grimerArts = sortedArts.filter((a) => a.dex === 88);
    const mukArts = sortedArts.filter((a) => a.dex === 89);
    const artworkOptions = `<optgroup label="Grimer (${grimerArts.length})">${makeOptions(grimerArts)}</optgroup><optgroup label="Muk (${mukArts.length})">${makeOptions(mukArts)}</optgroup>`;
    const kind = draft.kind || 'artwork';
    content.innerHTML = `<div class="editor-form">
      <h2 id="pocketModalTitle">Edit pocket ${state.editingPocket.index + 1}</h2>
      <p class="hint">${esc(page.title)} · pick art from the archive, write a story insert, or leave a supporting slot for a physical card or photo.</p>
      <label class="field"><span>Pocket type</span>
        <select id="pocketKind">
          <option value="artwork" ${kind === 'artwork' ? 'selected' : ''}>Pokémon artwork</option>
          <option value="note" ${kind === 'note' ? 'selected' : ''}>Story note insert</option>
          <option value="supporting" ${kind === 'supporting' ? 'selected' : ''}>Supporting slot (card / photo placeholder)</option>
        </select>
      </label>
      <div id="pocketArtworkFields" class="editor-section">
        <label class="field"><span>Artwork</span><select id="pocketArtwork">${artworkOptions}</select></label>
        <div class="field-row">
          <label class="field"><span>Language printing</span><select id="pocketLang"></select></label>
          <label class="field"><span>Caption (optional)</span><input type="text" id="pocketCaption" maxlength="140" value="${esc(draft.caption || '')}" placeholder="e.g. Fossil · 1997"></label>
        </div>
        <p class="field-hint">Uses the first printing of that art in the chosen language; leave on earliest for the archive default.</p>
      </div>
      <div id="pocketTextFields" class="editor-section">
        <label class="field"><span id="pocketTitleLabel">Heading</span><input type="text" id="pocketTitle" maxlength="80" value="${esc(draft.title || '')}"></label>
        <label class="field"><span id="pocketBodyLabel">Text</span><textarea id="pocketBody" maxlength="400" placeholder="A short paragraph for the storybook page…">${esc(draft.body || '')}</textarea></label>
        <p class="field-hint">Keep it short — these fit inside one binder pocket.</p>
      </div>
      <div class="editor-actions">
        <button type="button" class="btn primary small" id="pocketSaveBtn">Save pocket</button>
        <button type="button" class="btn subtle small" data-close-pocket>Cancel</button>
        <span class="spacer"></span>
        <button type="button" class="btn subtle small" id="pocketOpenArtworkBtn">Open artwork details ↗</button>
      </div>
    </div>`;
    populatePocketLanguageSelect();
    updatePocketEditorSections();

    $('#pocketKind')?.addEventListener('change', () => {
      syncPocketDraftFromForm();
      renderPocketEditorForm();
    });
    $('#pocketArtwork')?.addEventListener('change', () => {
      syncPocketDraftFromForm();
      const artwork = artworks.find((a) => a.id === $('#pocketArtwork')?.value);
      if (artwork && !artwork.languages.includes(state.pocketDraft.language)) state.pocketDraft.language = '';
      renderPocketEditorForm();
    });
    $('#pocketSaveBtn')?.addEventListener('click', savePocketEditor);
    $('#pocketOpenArtworkBtn')?.addEventListener('click', () => {
      syncPocketDraftFromForm();
      const artId = state.pocketDraft?.artworkId;
      if (!artId || !artworks.some((a) => a.id === artId)) {
        toast('Pick an artwork first.');
        return;
      }
      closePocketEditor();
      openArtworkModal(artId);
    });
  }

  function savePocketEditor() {
    if (!state.editingPocket || !state.pocketDraft) return;
    syncPocketDraftFromForm();
    const page = state.binder?.pages.find((p) => p.id === state.editingPocket.pageId);
    if (!page) return;
    const draft = state.pocketDraft;
    let pocket;
    if (draft.kind === 'artwork') {
      const artwork = artworks.find((a) => a.id === draft.artworkId);
      if (!artwork) {
        toast('Pick an artwork first.');
        return;
      }
      pocket = {
        kind: 'artwork',
        artworkId: artwork.id,
        language: artwork.languages.includes(draft.language) ? draft.language : '',
        caption: String(draft.caption || '').slice(0, 140),
      };
    } else {
      pocket = {
        kind: draft.kind === 'note' ? 'note' : 'supporting',
        title: String(draft.title || (draft.kind === 'note' ? 'Story note' : 'Supporting slot')).slice(0, 80),
        body: String(draft.body || '').slice(0, 400),
      };
    }
    page.pockets[state.editingPocket.index] = pocket;
    saveBinder();
    const pageId = state.editingPocket.pageId;
    closePocketEditor();
    renderBinder();
    toast('Pocket updated.');
  }

  function closePocketEditor() {
    hideModal($('#pocketModal'));
    state.editingPocket = null;
    state.pocketDraft = null;
  }

  function openPageEditor(pageId) {
    const page = state.binder?.pages.find((p) => p.id === pageId);
    if (!page) return;
    state.editingPageId = pageId;
    showModal($('#pageModal'));
    renderPageEditorForm();
  }

  function renderPageEditorForm() {
    const content = $('#pageModalContent');
    if (!content) return;
    const page = state.binder?.pages.find((p) => p.id === state.editingPageId);
    if (!page) return;
    const pageNumber = state.binder.pages.findIndex((p) => p.id === page.id) + 1;
    content.innerHTML = `<div class="editor-form">
      <h2 id="pageModalTitle">Edit page ${pageNumber}</h2>
      <p class="hint">Give this 3×3 page a story beat. The title and subtitle sit above the pockets.</p>
      <label class="field"><span>Page title</span><input type="text" id="pageTitleInput" maxlength="120" value="${esc(page.title)}"></label>
      <label class="field"><span>Page subtitle</span><input type="text" id="pageSubtitleInput" maxlength="240" value="${esc(page.subtitle || '')}" placeholder="e.g. Grimer · where the story begins"></label>
      <div class="editor-actions">
        <button type="button" class="btn primary small" id="pageSaveBtn">Save page</button>
        <button type="button" class="btn subtle small" data-close-page>Cancel</button>
      </div>
    </div>`;
    $('#pageSaveBtn')?.addEventListener('click', () => {
      page.title = ($('#pageTitleInput')?.value || '').trim().slice(0, 120) || `Page ${pageNumber}`;
      page.subtitle = ($('#pageSubtitleInput')?.value || '').trim().slice(0, 240);
      saveBinder();
      closePageEditor();
      renderBinder();
      toast('Page updated.');
    });
  }

  function closePageEditor() {
    hideModal($('#pageModal'));
    state.editingPageId = null;
  }

  function addBinderPage() {
    if (!state.binder) return;
    const id = `page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const page = {
      id,
      title: `Page ${state.binder.pages.length + 1}`,
      subtitle: 'A new chapter — click a pocket to add art or notes.',
      pockets: Array.from({ length: 9 }, () => emptyBinderPocket()),
    };
    state.binder.pages.push(page);
    saveBinder();
    renderBinder();
    openPageEditor(id);
    window.setTimeout(() => {
      const el = document.querySelector(`.binder-page[data-page-id="${id}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  }

  function removeBinderPage(pageId) {
    if (!state.binder || state.binder.pages.length <= 1) {
      toast('Keep at least one page in the binder.');
      return;
    }
    const page = state.binder.pages.find((p) => p.id === pageId);
    if (!page) return;
    if (!window.confirm(`Remove “${page.title}” from the binder?`)) return;
    state.binder.pages = state.binder.pages.filter((p) => p.id !== pageId);
    saveBinder();
    renderBinder();
    toast('Page removed.');
  }

  function swapBinderPockets(src, dst) {
    if (!state.binder || !src || !dst) return;
    const pageA = state.binder.pages.find((p) => p.id === src.pageId);
    const pageB = state.binder.pages.find((p) => p.id === dst.pageId);
    if (!pageA || !pageB) return;
    if (src.pageId === dst.pageId && src.index === dst.index) return;
    const temp = pageA.pockets[src.index];
    pageA.pockets[src.index] = pageB.pockets[dst.index];
    pageB.pockets[dst.index] = temp;
    saveBinder();
    renderBinder();
    toast('Pockets swapped.');
  }

  function exportBinder() {
    if (!state.binder) return;
    const payload = {
      app: 'Grimer & Muk Archive',
      version: 1,
      exportedAt: new Date().toISOString(),
      pages: state.binder.pages,
    };
    const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'grimer-muk-binder.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast(`Exported ${plural(state.binder.pages.length, 'binder page', 'binder pages')}`);
  }

  function importBinderFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const sanitized = sanitizeBinder(parsed);
        state.binder = sanitized;
        saveBinder();
        renderBinder();
        toast(`Imported ${plural(sanitized.pages.length, 'binder page', 'binder pages')}`);
      } catch (err) {
        toast('Could not read that binder file.');
      }
    };
    reader.onerror = () => toast('Could not read that binder file.');
    reader.readAsText(file);
  }

  function resetBinder() {
    if (!window.confirm('Reset the binder to the original Grimer & Muk storybook layout? Your custom pages and pockets will be replaced.')) return;
    state.binder = { pages: defaultBinderPages() };
    saveBinder();
    renderBinder();
    toast('Storybook layout restored.');
  }

  // ------------------------------------------------------------------
  // Rendering: checklist
  // ------------------------------------------------------------------
  function renderChecklist() {
    const tbody = $('#checklistBody');
    const summary = $('#checklistSummary');
    if (!tbody) return;

    const sorted = artworks.slice().sort((a, b) => (a.dex - b.dex)
      || (a._sortKey || '').localeCompare(b._sortKey || '')
      || a.title.localeCompare(b.title)
      || a.id.localeCompare(b.id));

    // Group the original spreadsheet rows under the artwork they print.
    const rowsByArtwork = new Map();
    for (const row of checklist) {
      const card = row.matchedKey ? cardsByKey.get(row.matchedKey) : null;
      if (!card) continue;
      if (!rowsByArtwork.has(card.artworkId)) rowsByArtwork.set(card.artworkId, []);
      rowsByArtwork.get(card.artworkId).push(row);
    }
    for (const rows of rowsByArtwork.values()) rows.sort((a, b) => a.rowNumber - b.rowNumber);

    const grimerCount = sorted.filter((a) => a.dex === 88).length;
    const mukCount = sorted.filter((a) => a.dex === 89).length;
    const starterArtworkCount = sorted.filter((a) => rowsByArtwork.has(a.id)).length;
    const startedCount = sorted.filter((a) => isArtworkOwned(a)).length;
    const ownedVariantTotal = sorted.reduce((n, a) => n + artworkOwnedCount(a), 0);

    if (summary) {
      summary.innerHTML = `
        <span class="summary-pill"><strong>${sorted.length}</strong> artworks</span>
        <span class="summary-pill"><strong>${grimerCount}</strong> Grimer · <strong>${mukCount}</strong> Muk</span>
        <span class="summary-pill"><strong>${starterArtworkCount}</strong> from the original starter sheet</span>
        <span class="summary-pill"><strong>${startedCount}</strong> artworks started</span>
        <span class="summary-pill"><strong>${ownedVariantTotal}</strong> variants owned</span>`;
    }

    const sections = [
      { dex: 88, kicker: 'Species 088', title: 'Grimer' },
      { dex: 89, kicker: 'Species 089', title: 'Muk' },
    ];

    let html = '';
    for (const section of sections) {
      const list = sorted.filter((a) => a.dex === section.dex);
      if (!list.length) continue;
      const printings = list.reduce((n, a) => n + a.cardCount, 0);
      const langs = new Set();
      list.forEach((a) => a.languages.forEach((code) => langs.add(code)));
      html += `<tr class="checklist-section-row"><td colspan="6">
        <div class="checklist-section-head">
          <div>
            <p class="eyebrow">${esc(section.kicker)}</p>
            <h3>${esc(section.title)}</h3>
          </div>
          <p class="species-stats">${plural(list.length, 'artwork', 'artworks')} · ${plural(printings, 'printing', 'printings')} · ${plural(langs.size, 'language', 'languages')}</p>
        </div>
      </td></tr>`;

      list.forEach((artwork, index) => {
        const ownedVariants = artworkOwnedCount(artwork);
        const totalVariants = artwork._totalVariants || 0;
        const checked = ownedVariants > 0;
        const rows = rowsByArtwork.get(artwork.id) || [];
        const isStarter = rows.length > 0;

        const cover = artwork.cover
          ? imageTag(artwork.cover, { alt: `${artwork.title} artwork`, width: 240, sizes: '48px' })
          : '';
        const formTag = artwork.formGroup !== 'base'
          ? `<span class="mini-tag ${esc(artwork.formGroup)}">${esc(artwork.formLabel || (artwork.formGroup === 'alolan' ? 'Alolan' : 'Base + Alolan'))}</span>`
          : '';
        const langs = artwork.languages.map((code) => languagesByCode.get(code)).filter(Boolean);
        const langButtons = langs.map((lang) => `<button type="button" class="lang-code-btn${state.languages.has(lang.code) ? ' is-active' : ''}" data-open-artwork="${esc(artwork.id)}" data-artwork-lang="${esc(lang.code)}" title="${esc(lang.name)} — show printings in ${esc(lang.name)}" aria-label="Show ${esc(artwork.title)} printings in ${esc(lang.name)}">${esc(lang.short)}</button>`).join('');

        let starterHtml;
        if (isStarter) {
          starterHtml = rows.map((row) => {
            const enLabel = [row.englishSet, row.englishNo].filter(Boolean).join(' ');
            const jpLabel = [row.japaneseSet, row.japaneseNo].filter(Boolean).join(' ');
            const primary = enLabel || jpLabel;
            const jpExtra = jpLabel && jpLabel !== enLabel ? `<div class="cell-sub">JP: ${esc(jpLabel)}</div>` : '';
            const note = row.notes ? `<div class="cell-sub">${esc(row.notes)}</div>` : '';
            const condition = row.conditionNotes ? `<div class="cell-sub">Condition / variant: ${esc(row.conditionNotes)}</div>` : '';
            return `<div class="starter-row-line"><span class="cell-strong">Row ${row.rowNumber}</span> · ${esc(primary || '—')}</div>${jpExtra}${note}${condition}`;
          }).join('');
          const refRow = rows.find((row) => row.reference && /^https?:\/\//i.test(row.reference));
          if (refRow) starterHtml += `<div class="cell-sub"><a href="${esc(refRow.reference)}" target="_blank" rel="noopener">Reference ↗</a></div>`;
        } else {
          starterHtml = `<span class="cell-sub">Added from CardCorpus — not in the original 48-row starter sheet.</span>`;
        }

        html += `<tr${checked ? ' class="is-owned-row"' : ''}>
          <td class="chk-cell"><input type="checkbox" data-artwork-toggle="${esc(artwork.id)}" ${checked ? 'checked' : ''} aria-label="Mark artwork ${esc(artwork.title)} (${esc(artwork.firstSet || '')}) as owned" title="Reflects your collection tracker. Checking marks the default printing of the earliest set owned; clearing removes all variants of every printing in this artwork."></td>
          <td class="row-num">${index + 1}</td>
          <td>
            <div class="card-cell artwork-cell">
              <button type="button" class="table-thumb table-thumb-btn" data-open-artwork="${esc(artwork.id)}" aria-label="Open artwork ${esc(artwork.title)}">${cover}</button>
              <div class="artwork-cell-text">
                <button type="button" class="checklist-artwork-title" data-open-artwork="${esc(artwork.id)}">${esc(artwork.title)}</button>
                ${formTag}
                <div class="cell-sub">${esc(artwork.firstSet || '')} · ${esc(artwork.firstYear || '—')}</div>
              </div>
            </div>
          </td>
          <td><div class="artwork-lang-list checklist-langs">${langButtons}</div></td>
          <td>
            <span class="cell-strong">${plural(artwork.cardCount, 'printing', 'printings')}</span>
            <div class="cell-sub">${ownedVariants}/${totalVariants} variants owned</div>
          </td>
          <td class="note-cell">${starterHtml}</td>
        </tr>`;
      });
    }
    tbody.innerHTML = html;
  }

  // ------------------------------------------------------------------
  // Rendering: guide
  // ------------------------------------------------------------------
  function renderGuide() {
    // Coverage table
    const coverage = $('#coverageTable');
    if (coverage) {
      const rows = meta.guide.languageCoverage || [];
      const headers = ['Language', 'Code', 'Spreadsheet Grimer', 'Spreadsheet Muk', 'CardCorpus cards', 'CardCorpus variants'];
      let totalXG = 0;
      let totalXM = 0;
      let totalLive = 0;
      let totalLiveVariants = 0;
      const body = rows.map((row) => {
        const code = row.Code || '';
        const liveCode = XLSX_CODE_MAP[code] || code.toLowerCase();
        const live = languagesByCode.get(liveCode);
        const g = Number(row['Grimer catalogued printings']) || 0;
        const m = Number(row['Muk catalogued printings']) || 0;
        totalXG += g;
        totalXM += m;
        const liveCards = live ? live.cardCount : 0;
        const liveVariants = live ? live.variantCount : 0;
        totalLive += liveCards;
        totalLiveVariants += liveVariants;
        return `<tr>
          <td><strong>${esc(row.Language)}</strong></td>
          <td><span class="code-chip">${esc(code)}</span></td>
          <td>${g}</td>
          <td>${m}</td>
          <td>${liveCards}</td>
          <td>${liveVariants}</td>
        </tr>`;
      }).join('');
      coverage.innerHTML = `<thead><tr>${headers.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><td><strong>Total</strong></td><td></td><td><strong>${totalXG}</strong></td><td><strong>${totalXM}</strong></td><td><strong>${totalLive}</strong></td><td><strong>${totalLiveVariants}</strong></td></tr></tfoot>`;
      const note = $('#coverageNote');
      if (note) {
        note.textContent = `The spreadsheet's census listed 506 PokéNomad printings (${totalXG} Grimer + ${totalXM} Muk). The live CardCorpus catalogue used by this archive currently has ${totalLive} unique cards and ${totalLiveVariants} variants in those same 14 languages, after removing duplicate entries for cards that show both Muk and Alolan Muk. CardCorpus treats finishes, editions and stamps as variants of a card rather than separate cards.`;
      }
    }

    // Foil guide table
    const foil = $('#foilTable');
    if (foil && meta.guide.foilGuide && meta.guide.foilGuide.length) {
      const headers = Object.keys(meta.guide.foilGuide[0]);
      foil.innerHTML = `<thead><tr>${headers.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>` +
        meta.guide.foilGuide.map((row) => `<tr>${headers.map((h) => `<td>${esc(row[h] || '—')}</td>`).join('')}</tr>`).join('') + '</tbody>';
    }

    // Read me table
    const readme = $('#readmeTable');
    if (readme && meta.guide.readme && meta.guide.readme.length) {
      const headers = Object.keys(meta.guide.readme[0]);
      readme.innerHTML = `<thead><tr>${headers.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>` +
        meta.guide.readme.map((row) => `<tr>${headers.map((h) => `<td>${esc(row[h] || '—')}</td>`).join('')}</tr>`).join('') + '</tbody>';
    }

    const credits = $('#creditsBody');
    if (credits) {
      credits.innerHTML = `
        <p><strong>Card data:</strong> <a href="${esc(meta.source.url)}" target="_blank" rel="noopener">CardCorpus (cardcorpus.com)</a>, an open Pokémon TCG dataset published as static JSON with no key. Licensed <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>.</p>
        <p><strong>Card artwork:</strong> served from CardCorpus's image mirror (<code>img.cardcorpus.com</code>) at 240, 480 and 960 px AVIF. Pokémon names and card pictures belong to their respective owners; the CC BY 4.0 licence covers the compiled data, not the artwork.</p>
        <p><strong>This archive:</strong> ${meta.stats.cardCount} unique card printings, ${meta.stats.variantCount} variants and ${meta.stats.artworkCount} artworks across ${meta.stats.languageCount} languages, built from ${meta.stats.setCount} sets and products. Data generated ${esc(meta.generated)}.</p>
        <p><strong>Sources:</strong></p>
        <ul class="credits-list">
          <li><a href="${esc(meta.source.api)}" target="_blank" rel="noopener">pokemon.cardcorpus.com/v1/</a> — open JSON API</li>
          <li><a href="https://www.cardcorpus.com/explore" target="_blank" rel="noopener">CardCorpus Explore</a> — browse the same data on CardCorpus</li>
          <li><a href="https://www.cardcorpus.com/docs" target="_blank" rel="noopener">CardCorpus docs</a> — schemas and field reference</li>
          <li><a href="https://bulbapedia.bulbagarden.net/wiki/Grimer_(TCG)" target="_blank" rel="noopener">Bulbapedia: Grimer (TCG)</a> and <a href="https://bulbapedia.bulbagarden.net/wiki/Muk_(TCG)" target="_blank" rel="noopener">Muk (TCG)</a></li>
        </ul>
        <p><strong>Collection data:</strong> your owned checkboxes are stored only in this browser's <code>localStorage</code>. Nothing is uploaded. Use Export in the collection manager to back them up as JSON.</p>
        <p>Fan-made and not affiliated with Nintendo, Creatures Inc., GAME FREAK inc. or The Pokémon Company.</p>`;
    }
  }

  // ------------------------------------------------------------------
  // Rendering: collection modal
  // ------------------------------------------------------------------
  function breakdownRow(label, subset) {
    const total = subset.reduce((n, c) => n + c.variantCount, 0);
    const owned = subset.reduce((n, c) => n + ownedVariantCount(c), 0);
    const pct = total ? Math.round((owned / total) * 100) : 0;
    return `<div class="breakdown-row">
      <span class="breakdown-label">${esc(label)}</span>
      <span class="breakdown-track"><span style="width:${pct}%"></span></span>
      <span class="breakdown-value">${owned}/${total}</span>
    </div>`;
  }

  function speciesCollectionRow(label, subset) {
    const total = subset.length;
    const owned = subset.filter(isCardOwned).length;
    const pct = total ? Math.round((owned / total) * 100) : 0;
    return `<div class="breakdown-row">
      <span class="breakdown-label">${esc(label)}</span>
      <span class="breakdown-track"><span style="width:${pct}%"></span></span>
      <span class="breakdown-value">${owned}/${total}</span>
    </div>`;
  }

  function renderSpeciesCollectionModal(data, content) {
    const ownedPrintings = data.cards.filter(isCardOwned);
    const ownedVariants = data.cards.reduce((n, c) => n + ownedVariantCount(c), 0);
    const ownedArts = data.artworks.filter(isArtworkOwned).length;
    const ownedLangs = new Set(ownedPrintings.map((c) => c.language));
    const formRows = data.formGroups.map((fg) => speciesCollectionRow(fg.label, data.cards.filter((c) => c.formGroup === fg.value))).join('');
    const langRows = data.languages.map((lang) => speciesCollectionRow(`${lang.short} · ${lang.name}`, data.cards.filter((c) => c.language === lang.code))).join('');
    content.innerHTML = `
      <h2 id="collectionModalTitle">${esc(data.species.name)} collection</h2>
      <p class="muted">Tracked privately in this browser. Open a card to load its variants and tick the ones you own.</p>
      <div class="collection-overview">
        <div class="collection-stat"><span>Variants owned</span><strong>${ownedVariants}</strong><small>across this species</small></div>
        <div class="collection-stat"><span>Printings started</span><strong>${ownedPrintings.length}</strong><small>of ${data.cards.length}</small></div>
        <div class="collection-stat"><span>Artworks started</span><strong>${ownedArts}</strong><small>of ${data.artworks.length}</small></div>
        <div class="collection-stat"><span>Languages touched</span><strong>${ownedLangs.size}</strong><small>of ${data.languages.length}</small></div>
      </div>
      <h3 style="margin:0 0 9px;font-size:15px">By form</h3>
      <div class="breakdown-list">${formRows}</div>
      <h3 style="margin:0 0 9px;font-size:15px">By language</h3>
      <div class="breakdown-list">${langRows}</div>
      <div class="collection-actions">
        <button type="button" class="btn primary small" id="collectionExportBtn">Export JSON</button>
        <button type="button" class="btn subtle small" id="collectionImportBtn">Import JSON</button>
        <span class="spacer"></span>
        <button type="button" class="btn danger small" id="collectionResetBtn">Clear collection</button>
      </div>
      <p class="collection-note">CardCorpus treats finishes, editions and stamps as variants of a printing. Variants for non-Grimer/Muk cards load on demand when you open a card; owned ids are stored in the same global collection. Export, import and clear affect the whole browser collection.</p>`;
    $('#collectionExportBtn')?.addEventListener('click', exportCollection);
    $('#collectionImportBtn')?.addEventListener('click', () => $('#importFileInput')?.click());
    $('#collectionResetBtn')?.addEventListener('click', resetCollection);
  }

  function renderCollectionModal() {
    const content = $('#collectionModalContent');
    if (!content) return;
    if (state.view === 'species' && state.speciesData) {
      renderSpeciesCollectionModal(state.speciesData, content);
      return;
    }
    const totalVariants = meta.stats.variantCount;
    const totalCards = meta.stats.cardCount;
    const ownedVariants = cards.reduce((n, c) => n + ownedVariantCount(c), 0);
    const ownedCards = cards.filter(isCardOwned).length;
    const pct = totalVariants ? (ownedVariants / totalVariants) * 100 : 0;
    const pctLabel = ownedVariants === 0 ? '0' : (pct < 10 ? pct.toFixed(1) : String(Math.round(pct)));

    const grimerCards = cards.filter((c) => c.dex === 88);
    const mukCards = cards.filter((c) => c.dex === 89);
    const formRows = meta.formGroups.map((fg) => breakdownRow(fg.label, cards.filter((c) => c.formGroup === fg.value))).join('');
    const languageRows = meta.languages.filter((l) => l.cardCount > 0).map((lang) => breakdownRow(`${lang.short} · ${lang.name}`, cards.filter((c) => c.language === lang.code))).join('');

    content.innerHTML = `
      <h2 id="collectionModalTitle">Your collection</h2>
      <p class="muted">Tracked privately in this browser. Checkboxes live on every variant in the card detail view.</p>
      <div class="collection-overview">
        <div class="collection-stat"><span>Variants owned</span><strong>${ownedVariants}</strong><small>of ${totalVariants}</small></div>
        <div class="collection-stat"><span>Cards started</span><strong>${ownedCards}</strong><small>of ${totalCards}</small></div>
        <div class="collection-stat"><span>Completion</span><strong>${pctLabel}%</strong><small>by variants</small></div>
        <div class="collection-stat"><span>Remaining</span><strong>${totalVariants - ownedVariants}</strong><small>variants to find</small></div>
      </div>
      <div class="collection-progress-big"><span style="width:${pct}%"></span></div>
      <h3 style="margin:0 0 9px;font-size:15px">By species &amp; form</h3>
      <div class="breakdown-list">
        ${breakdownRow('Grimer', grimerCards)}
        ${breakdownRow('Muk', mukCards)}
        ${formRows}
      </div>
      <h3 style="margin:0 0 9px;font-size:15px">By language</h3>
      <div class="breakdown-list">${languageRows}</div>
      <div class="collection-actions">
        <button type="button" class="btn primary small" id="collectionExportBtn">Export JSON</button>
        <button type="button" class="btn subtle small" id="collectionImportBtn">Import JSON</button>
        <span class="spacer"></span>
        <button type="button" class="btn danger small" id="collectionResetBtn">Clear collection</button>
      </div>
      <p class="collection-note">Export creates a backup file listing every owned variant id. Import replaces the current collection with the valid ids in that file. Collection data is never sent anywhere; the rest of the site only needs the static CardCorpus JSON in <code>data/</code>.</p>`;

    const exportBtn = $('#collectionExportBtn');
    if (exportBtn) exportBtn.addEventListener('click', exportCollection);
    const importBtn = $('#collectionImportBtn');
    if (importBtn) importBtn.addEventListener('click', () => $('#importFileInput')?.click());
    const resetBtn = $('#collectionResetBtn');
    if (resetBtn) resetBtn.addEventListener('click', resetCollection);
  }

  // ------------------------------------------------------------------
  // View switching and modal open/close
  // ------------------------------------------------------------------
  function updateBodyModalState() {
    const open = !$('#cardModal').classList.contains('hidden')
      || !$('#artworkModal').classList.contains('hidden')
      || !$('#collectionModal').classList.contains('hidden')
      || !$('#pocketModal').classList.contains('hidden')
      || !$('#pageModal').classList.contains('hidden');
    document.body.classList.toggle('modal-open', open);
  }

  function showModal(modal) {
    if (modal.classList.contains('hidden')) {
      lastFocused = document.activeElement;
      modal.classList.remove('hidden');
      updateBodyModalState();
      const closeBtn = modal.querySelector('.modal-close');
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    }
  }

  function hideModal(modal) {
    if (modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    updateBodyModalState();
    if (lastFocused && lastFocused.isConnected && !document.body.classList.contains('modal-open')) {
      try { lastFocused.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function openCardModal(cardKey, opts = {}) {
    const card = cardsByKey.get(cardKey);
    if (!card) return;
    if (state.activeCardKey !== cardKey) {
      state.activeCardKey = cardKey;
      const defaultVariant = card.variants.find((v) => v.default) || card.variants.find((v) => v.id === card.defaultVariant) || card.variants[0];
      state.selectedVariantKey = defaultVariant ? defaultVariant.key : (card.defaultVariant || null);
    }
    const modal = $('#cardModal');
    const panel = modal.querySelector('.modal-panel');
    showModal(modal);
    if (card._needsLoad) {
      renderCardModalLoading(card);
      if (!opts.skipURL) writeURL();
      ensureCardLoaded(card).then(() => {
        if (state.activeCardKey !== cardKey) return;
        renderCardModal(false);
        if (panel && opts.resetScroll !== false) panel.scrollTop = 0;
        ensureCardPriceData(card);
        refreshProgress();
        if (state.view === 'species') renderSpeciesGallery();
      }).catch((err) => {
        if (state.activeCardKey !== cardKey) return;
        renderCardModalError(card, err);
      });
      return;
    }
    renderCardModal(false);
    ensureCardPriceData(card);
    if (opts.resetScroll !== false) {
      if (panel) panel.scrollTop = 0;
    }
    if (!opts.skipURL) writeURL();
  }

  function closeCardModal(opts = {}) {
    hideModal($('#cardModal'));
    state.activeCardKey = null;
    state.selectedVariantKey = null;
    if (!opts.skipURL) writeURL();
  }

  function openArtworkModal(artworkId, opts = {}) {
    const artwork = artworkLookup.get(artworkId);
    if (!artwork) return;
    state.activeArtworkId = artworkId;
    state.artworkModalLanguage = opts.lang && artwork.languages.includes(opts.lang) ? opts.lang : null;
    showModal($('#artworkModal'));
    renderArtworkModal(false);
    if (!opts.skipURL) writeURL();
  }

  function closeArtworkModal(opts = {}) {
    hideModal($('#artworkModal'));
    state.activeArtworkId = null;
    state.artworkModalLanguage = null;
    if (!opts.skipURL) writeURL();
  }

  function openCollectionModal() {
    showModal($('#collectionModal'));
    renderCollectionModal();
  }

  function closeCollectionModal() {
    hideModal($('#collectionModal'));
  }

  function closeAllModals(opts = {}) {
    ['#cardModal', '#artworkModal', '#collectionModal', '#pocketModal', '#pageModal'].forEach((sel) => hideModal($(sel)));
    state.activeCardKey = null;
    state.selectedVariantKey = null;
    state.activeArtworkId = null;
    state.artworkModalLanguage = null;
    state.editingPocket = null;
    state.pocketDraft = null;
    state.editingPageId = null;
    if (!opts.skipURL) writeURL();
  }

  function refreshOpenModals() {
    if (!$('#cardModal').classList.contains('hidden')) renderCardModal(true);
    if (!$('#artworkModal').classList.contains('hidden')) renderArtworkModal(true);
    if (!$('#collectionModal').classList.contains('hidden')) renderCollectionModal();
  }

  function switchView(view, opts = {}) {
    if (!VIEWS.includes(view)) view = 'gallery';
    const changed = state.view !== view;
    if (changed && !opts.skipClose) closeAllModals({ skipURL: true });
    state.view = view;
    $$('.view').forEach((section) => {
      section.classList.toggle('hidden', section.id !== `view-${view}`);
    });
    $$('.nav-btn').forEach((btn) => {
      const active = btn.dataset.view === view;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-current', active ? 'page' : 'false');
    });
    renderCurrentView();
    refreshProgress();
    if (!opts.skipURL) writeURL();
    if (!opts.skipScroll && changed) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderCurrentView() {
    if (state.view === 'gallery') renderGallery();
    else if (state.view === 'binder') renderBinder();
    else if (state.view === 'species') renderSpeciesView();
    else if (state.view === 'checklist') renderChecklist();
    else if (state.view === 'guide') renderGuide();
  }

  // ------------------------------------------------------------------
  // Event wiring
  // ------------------------------------------------------------------
  function bindEvents() {
    // Header / global buttons
    $('#themeToggle')?.addEventListener('click', toggleTheme);
    $('#collectionBtn')?.addEventListener('click', openCollectionModal);
    $('#stripExportBtn')?.addEventListener('click', exportCollection);
    $('#stripImportBtn')?.addEventListener('click', () => $('#importFileInput')?.click());
    $('#stripManageBtn')?.addEventListener('click', openCollectionModal);
    $('#importFileInput')?.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importCollectionFile(file);
      e.target.value = '';
    });

    // Story binder controls
    $('#binderAddPageBtn')?.addEventListener('click', addBinderPage);
    $('#binderExportBtn')?.addEventListener('click', exportBinder);
    $('#binderImportBtn')?.addEventListener('click', () => $('#binderImportInput')?.click());
    $('#binderResetBtn')?.addEventListener('click', resetBinder);
    $('#binderImportInput')?.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importBinderFile(file);
      e.target.value = '';
    });

    // Binder drag-and-drop pocket swapping (desktop)
    const binderPagesEl = $('#binderPages');
    binderPagesEl?.addEventListener('dragstart', (e) => {
      const pocket = e.target.closest('.binder-pocket');
      if (!pocket) return;
      state.dragPocket = { pageId: pocket.dataset.pageId, index: Number(pocket.dataset.pocketIndex) };
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `${pocket.dataset.pageId}:${pocket.dataset.pocketIndex}`);
      }
      pocket.classList.add('is-dragging');
    });
    binderPagesEl?.addEventListener('dragend', (e) => {
      $$('.binder-pocket.is-dragging, .binder-pocket.is-drop-target').forEach((el) => el.classList.remove('is-dragging', 'is-drop-target'));
      state.dragPocket = null;
    });
    binderPagesEl?.addEventListener('dragover', (e) => {
      const pocket = e.target.closest('.binder-pocket');
      if (!pocket || !state.dragPocket) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      $$('.binder-pocket.is-drop-target').forEach((el) => { if (el !== pocket) el.classList.remove('is-drop-target'); });
      pocket.classList.add('is-drop-target');
    });
    binderPagesEl?.addEventListener('drop', (e) => {
      const pocket = e.target.closest('.binder-pocket');
      if (!pocket || !state.dragPocket) return;
      e.preventDefault();
      const dst = { pageId: pocket.dataset.pageId, index: Number(pocket.dataset.pocketIndex) };
      const src = state.dragPocket;
      state.dragPocket = null;
      state.suppressPocketClick = Date.now() + 300;
      swapBinderPockets(src, dst);
    });

    // Nav
    $$('.nav-btn').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
    $$('[data-nav-view]').forEach((el) => el.addEventListener('click', (e) => {
      e.preventDefault();
      switchView(el.dataset.navView);
    }));
    $('#heroBrowseBtn')?.addEventListener('click', () => {
      $('#filterPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('#heroBinderBtn')?.addEventListener('click', () => switchView('binder'));

    // Search
    let searchTimer = null;
    $('#searchInput')?.addEventListener('input', (e) => {
      const value = e.target.value;
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        state.q = value.trim();
        const clear = $('#clearSearch');
        if (clear) clear.classList.toggle('hidden', !state.q);
        renderActiveFilters();
        renderGallery();
        writeURL();
      }, 110);
    });
    $('#clearSearch')?.addEventListener('click', () => {
      state.q = '';
      const input = $('#searchInput');
      if (input) { input.value = ''; input.focus(); }
      syncFilterUI();
      renderGallery();
      writeURL();
    });
    $('#clearFilters')?.addEventListener('click', clearAllFilters);
    $('#sortSelect')?.addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderGallery();
      writeURL();
    });

    // Filter chips (delegated)
    $('#speciesFilters')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-species]');
      if (!chip) return;
      state.species = chip.dataset.species;
      syncFilterUI();
      renderGallery();
      writeURL();
    });
    $('#languageFilters')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-lang]');
      if (!chip) return;
      const code = chip.dataset.lang;
      if (code === 'all') {
        state.languages = new Set();
      } else if (state.languages.has(code)) {
        state.languages.delete(code);
      } else {
        state.languages.add(code);
      }
      syncFilterUI();
      renderGallery();
      writeURL();
    });

    // Selects
    const bindSelect = (id, key) => {
      $(id)?.addEventListener('change', (e) => {
        state[key] = e.target.value;
        syncFilterUI();
        renderGallery();
        writeURL();
      });
    };
    bindSelect('#formSelect', 'form');
    bindSelect('#raritySelect', 'rarity');
    bindSelect('#finishSelect', 'finish');
    bindSelect('#ownedSelect', 'owned');
    bindSelect('#setSelect', 'set');

    $('#toggleOwnedViewBtn')?.addEventListener('click', () => {
      state.owned = state.owned === 'owned' ? 'all' : 'owned';
      syncFilterUI();
      renderGallery();
      writeURL();
    });

    // Active filter remove buttons
    $('#activeFilters')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-filter]');
      if (!btn) return;
      const kind = btn.dataset.removeFilter;
      const value = btn.dataset.removeValue;
      if (kind === 'q') state.q = '';
      else if (kind === 'species') state.species = 'all';
      else if (kind === 'language') state.languages.delete(value);
      else if (kind === 'form') state.form = 'all';
      else if (kind === 'rarity') state.rarity = 'all';
      else if (kind === 'finish') state.finish = 'all';
      else if (kind === 'owned') state.owned = 'all';
      else if (kind === 'set') state.set = 'all';
      syncFilterUI();
      renderGallery();
      writeURL();
    });

    // All Pokémon controls
    let speciesPickerTimer = null;
    $('#speciesPickerSearch')?.addEventListener('input', (e) => {
      const value = e.target.value;
      window.clearTimeout(speciesPickerTimer);
      speciesPickerTimer = window.setTimeout(() => {
        state.speciesSearch = value.trim();
        renderSpeciesPicker();
      }, 100);
    });
    $('#speciesGenerationSelect')?.addEventListener('change', (e) => {
      state.speciesGeneration = e.target.value;
      renderSpeciesPicker();
    });
    $('#speciesPickerGrid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-species-dex]');
      if (btn) openSpecies(btn.dataset.speciesDex);
    });
    let speciesSearchTimer = null;
    $('#speciesSearchInput')?.addEventListener('input', (e) => {
      const value = e.target.value;
      window.clearTimeout(speciesSearchTimer);
      speciesSearchTimer = window.setTimeout(() => {
        state.speciesFilters.q = value.trim();
        const clear = $('#speciesClearSearch');
        if (clear) clear.classList.toggle('hidden', !state.speciesFilters.q);
        renderSpeciesGallery();
      }, 110);
    });
    $('#speciesClearSearch')?.addEventListener('click', () => {
      state.speciesFilters.q = '';
      const input = $('#speciesSearchInput');
      if (input) { input.value = ''; input.focus(); }
      syncSpeciesFilterUI();
      renderSpeciesGallery();
    });
    $('#speciesSortSelect')?.addEventListener('change', (e) => {
      state.speciesFilters.sort = e.target.value;
      renderSpeciesGallery();
    });
    const bindSpeciesSelect = (id, key) => {
      $(id)?.addEventListener('change', (e) => {
        state.speciesFilters[key] = e.target.value;
        syncSpeciesFilterUI();
        renderSpeciesGallery();
      });
    };
    bindSpeciesSelect('#speciesFormSelect', 'form');
    bindSpeciesSelect('#speciesRaritySelect', 'rarity');
    bindSpeciesSelect('#speciesOwnedSelect', 'owned');
    bindSpeciesSelect('#speciesSetSelect', 'set');
    $('#speciesLanguageFilters')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-species-lang]');
      if (!chip) return;
      const code = chip.dataset.speciesLang;
      if (code === 'all') state.speciesFilters.languages = new Set();
      else if (state.speciesFilters.languages.has(code)) state.speciesFilters.languages.delete(code);
      else state.speciesFilters.languages.add(code);
      syncSpeciesFilterUI();
      renderSpeciesGallery();
    });
    $('#speciesResetFilters')?.addEventListener('click', resetSpeciesFilters);
    $('#speciesToggleOwnedBtn')?.addEventListener('click', () => {
      state.speciesFilters.owned = state.speciesFilters.owned === 'owned' ? 'all' : 'owned';
      syncSpeciesFilterUI();
      renderSpeciesGallery();
    });

    // Document-level clicks for modal actions and delegated buttons
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;

      const speciesBack = target.closest('[data-species-back]');
      if (speciesBack) { e.preventDefault(); closeSpeciesDetail(); return; }
      const retrySpecies = target.closest('[data-retry-species]');
      if (retrySpecies) { e.preventDefault(); openSpecies(Number(retrySpecies.dataset.retrySpecies)); return; }
      const retryCard = target.closest('[data-retry-card]');
      if (retryCard) { e.preventDefault(); openCardModal(retryCard.dataset.retryCard, { resetScroll: false }); return; }
      const clearSpecies = target.closest('[data-clear-species-filters]');
      if (clearSpecies) { e.preventDefault(); resetSpeciesFilters(); return; }

      const closePocket = target.closest('[data-close-pocket]');
      if (closePocket) { closePocketEditor(); return; }
      const closePage = target.closest('[data-close-page]');
      if (closePage) { closePageEditor(); return; }
      const closeCard = target.closest('[data-close-card]');
      if (closeCard) { closeCardModal(); return; }
      const closeArtwork = target.closest('[data-close-artwork]');
      if (closeArtwork) { closeArtworkModal(); return; }
      const closeCollection = target.closest('[data-close-collection]');
      if (closeCollection) { closeCollectionModal(); return; }

      const editPage = target.closest('[data-edit-page]');
      if (editPage) { e.preventDefault(); openPageEditor(editPage.dataset.editPage); return; }
      const removePage = target.closest('[data-remove-page]');
      if (removePage) { e.preventDefault(); removeBinderPage(removePage.dataset.removePage); return; }
      const pocketBtn = target.closest('.binder-pocket');
      if (pocketBtn) {
        if (Date.now() < state.suppressPocketClick) return;
        e.preventDefault();
        openPocketEditor(pocketBtn.dataset.pageId, Number(pocketBtn.dataset.pocketIndex));
        return;
      }

      const clearFilters = target.closest('[data-clear-filters]');
      if (clearFilters) { clearAllFilters(); return; }

      const quickOwn = target.closest('[data-quick-own]');
      if (quickOwn) {
        e.preventDefault();
        const card = cardsByKey.get(quickOwn.dataset.quickOwn);
        toggleDefaultVariant(card);
        return;
      }

      const openCard = target.closest('[data-open-card]');
      if (openCard) {
        e.preventDefault();
        openCardModal(openCard.dataset.openCard, { resetScroll: true });
        return;
      }

      const artworkModalLang = target.closest('[data-artwork-modal-lang]');
      if (artworkModalLang) {
        e.preventDefault();
        state.artworkModalLanguage = artworkModalLang.dataset.artworkModalLang || null;
        renderArtworkModal(false);
        return;
      }

      const openArtwork = target.closest('[data-open-artwork]');
      if (openArtwork) {
        e.preventDefault();
        openArtworkModal(openArtwork.dataset.openArtwork, { lang: openArtwork.dataset.artworkLang || null });
        return;
      }

      const selectVariant = target.closest('[data-select-variant]');
      if (selectVariant) {
        e.preventDefault();
        state.selectedVariantKey = selectVariant.dataset.selectVariant;
        renderCardModal(true);
        return;
      }

      const toggleVariantBtn = target.closest('button[data-toggle-variant]');
      if (toggleVariantBtn) {
        e.preventDefault();
        toggleVariant(toggleVariantBtn.dataset.toggleVariant);
        return;
      }

      const ownAll = target.closest('[data-own-all]');
      if (ownAll) {
        e.preventDefault();
        markAllVariants(cardsByKey.get(ownAll.dataset.ownAll));
        return;
      }

      const clearCard = target.closest('[data-clear-card]');
      if (clearCard) {
        e.preventDefault();
        setCardOwned(cardsByKey.get(clearCard.dataset.clearCard), false);
        return;
      }
    });

    // Document-level change events
    document.addEventListener('change', (e) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.matches('[data-variant-check]')) {
        toggleVariant(target.dataset.variantCheck, target.checked);
      } else if (target.matches('[data-artwork-toggle]')) {
        const artwork = artworks.find((a) => a.id === target.dataset.artworkToggle);
        if (artwork) setArtworkOwned(artwork, target.checked);
      }
    });

    // Keyboard
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#pocketModal').classList.contains('hidden')) closePocketEditor();
      else if (!$('#pageModal').classList.contains('hidden')) closePageEditor();
      else if (!$('#collectionModal').classList.contains('hidden')) closeCollectionModal();
      else if (!$('#cardModal').classList.contains('hidden')) closeCardModal();
      else if (!$('#artworkModal').classList.contains('hidden')) closeArtworkModal();
    });
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function showLoadError(err) {
    const loading = $('#loadingState');
    const error = $('#errorState');
    const grid = $('#cardGrid');
    const loadWrap = $('#loadMoreWrap');
    if (loading) loading.classList.add('hidden');
    if (grid) grid.innerHTML = '';
    if (loadWrap) loadWrap.classList.add('is-hidden');
    const resultCount = $('#resultCount');
    if (resultCount) resultCount.textContent = 'Archive unavailable';
    if (!error) return;
    const localHint = window.location.protocol === 'file:'
      ? 'You opened this file directly. Start a tiny local server from the project folder with <code>python -m http.server 8080</code> and open <code>http://localhost:8080</code>, or deploy it to Netlify.'
      : 'Check that the <code>data/</code> folder was deployed alongside <code>index.html</code> and that your connection can reach CardCorpus image/data hosts.';
    error.innerHTML = `<h3>Could not load the archive data</h3><p>${localHint}</p><p class="small muted">${esc(err && err.message ? err.message : '')}</p>`;
    error.classList.remove('hidden');
  }

  async function init() {
    initTheme();
    bindEvents();

    if (window.location.protocol === 'file:') {
      // fetch() is blocked on file:// in most browsers; still show a clear error early.
      showLoadError(new Error('file:// fetch is not available'));
      return;
    }

    document.querySelectorAll('.modal').forEach((modal) => {
      if (!modal.classList.contains('hidden')) modal.classList.add('hidden');
    });

    try {
      const [cardsRes, metaRes, checklistRes] = await Promise.all([
        fetch('data/cards.json'),
        fetch('data/meta.json'),
        fetch('data/checklist.json'),
      ]);
      if (!cardsRes.ok || !metaRes.ok || !checklistRes.ok) {
        throw new Error(`Data files returned ${cardsRes.status}/${metaRes.status}/${checklistRes.status}`);
      }
      const [cardsData, metaData, checklistData] = await Promise.all([
        cardsRes.json(),
        metaRes.json(),
        checklistRes.json(),
      ]);
      cards = cardsData;
      meta = metaData;
      checklist = checklistData;
    } catch (err) {
      showLoadError(err);
      return;
    }

    cardsByKey = new Map(cards.map((card) => [card.key, card]));
    for (const card of cards) {
      card._searchFold = fold(card.search || '');
      for (const variant of card.variants) {
        variantsByKey.set(variant.key, { variant, card });
      }
    }
    languagesByCode = new Map(meta.languages.map((lang) => [lang.code, lang]));
    genericLanguageInfo('ru');
    genericLanguageInfo('pl');
    sets = meta.sets || [];
    const formLabels = new Map(meta.formGroups.map((fg) => [fg.value, fg.label]));
    artworks = (meta.artworks || []).map((artwork) => {
      const groupCards = artwork.cardKeys.map((key) => cardsByKey.get(key)).filter(Boolean);
      const firstCard = cardsByKey.get(artwork.coverKey) || groupCards[0] || null;
      const setIds = new Set(groupCards.map((card) => card.set.id));
      const finishes = new Set();
      const rarities = new Set();
      let totalVariants = 0;
      for (const card of groupCards) {
        totalVariants += card.variantCount;
        for (const finish of card.finishSummary || []) finishes.add(finish);
        rarities.add(rarityValue(card));
      }
      const speciesName = groupCards[0]?.speciesName || artwork.speciesName;
      const dex = groupCards[0]?.dex || (speciesName === 'Grimer' ? 88 : 89);
      const formGroup = groupCards[0]?.formGroup || artwork.formGroup;
      const firstSet = firstCard ? (firstCard.set.englishName || firstCard.set.name) : '';
      const searchBits = [
        artwork.title,
        speciesName,
        firstSet,
        artwork.firstYear,
        ...artwork.languages.map((code) => {
          const lang = languagesByCode.get(code);
          return lang ? `${lang.name} ${lang.short} ${lang.code}` : code;
        }),
        ...groupCards.map((card) => `${card.name} ${card.englishName} ${card.set.name} ${card.set.englishName} ${card.number.printed || ''} ${card.rarityLabel || card.rarity || ''} ${card.search || ''}`),
      ];
      return {
        ...artwork,
        dex,
        speciesName,
        formGroup,
        formLabel: formLabels.get(formGroup) || formGroup,
        firstSet,
        _cards: groupCards,
        _setIds: setIds,
        _finishes: finishes,
        _rarities: rarities,
        _totalVariants: totalVariants,
        _sortKey: firstCard ? (firstCard.released.sort || firstCard.released.date || '') : String(artwork.firstYear || ''),
        _searchFold: fold(searchBits.join(' ')),
      };
    });
    artworkLookup.clear();
    for (const artwork of artworks) artworkLookup.set(artwork.id, artwork);

    state.binder = loadBinder();
    state.ownedMap = loadOwned();
    readURL();

    renderHero();
    renderFilters();
    renderGuide();

    if (!$('#loadingState').classList.contains('hidden')) {
      $('#loadingState').classList.add('hidden');
    }
    $('#errorState')?.classList.add('hidden');

    syncFilterUI();
    refreshProgress();
    switchView(state.view, { skipURL: true, skipScroll: true, skipClose: true });

    // Open deep-linked modals after the underlying view is ready.
    if (state.view === 'species' && state.speciesDex) {
      // Species data loads asynchronously; openPendingSpeciesDeepLinks() opens the modals once ready.
      writeURL();
      return;
    }
    if (state.activeArtworkId && artworkLookup.has(state.activeArtworkId)) openArtworkModal(state.activeArtworkId, { skipURL: true });
    if (state.activeCardKey && cardsByKey.has(state.activeCardKey)) openCardModal(state.activeCardKey, { skipURL: true, resetScroll: true });
    writeURL();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
