const STORAGE_KEY = "cities.phone.v2";
const SKIP_KEY = "cities.phone.skips";
const EXPLORE_KEY = "cities.phone.explore";
const SESSION_KEY = "cities.phone.session";
const BAND_LABEL = { top: "Top of the list", middle: "Middle of the list", bottom: "Bottom of the list" };

const screens = {
  origin: document.querySelector("#origin"),
  vote: document.querySelector("#vote"),
  list: document.querySelector("#list"),
  detail: document.querySelector("#detail"),
};

const config = loadConfig();
let bundle = null;
let metros = [];
let view = "origin";
let bandCursor = 0;
let detailName = null;
let listMode = "reveal";
const skips = new Set(JSON.parse(sessionStorage.getItem(SKIP_KEY) || "[]"));

function loadConfig() {
  try {
    return JSON.parse(document.getElementById("cities-config").textContent);
  } catch (err) {
    return {};
  }
}

function freshNonce() {
  return Math.floor(Math.random() * 0x7ffffffe) + 1;
}

function loadNonce() {
  const saved = Number(sessionStorage.getItem(EXPLORE_KEY));
  if (Number.isInteger(saved) && saved > 0) return saved;
  const nonce = freshNonce();
  sessionStorage.setItem(EXPLORE_KEY, String(nonce));
  return nonce;
}

let exploreNonce = loadNonce();
let forceExplore = false;

function bumpExplore() {
  exploreNonce += 1;
  sessionStorage.setItem(EXPLORE_KEY, String(exploreNonce));
}

const state = loadState();

function loadState() {
  localStorage.removeItem("cities.phone.v1");
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  const started = saved.started === true && !!saved.origin;
  return {
    started,
    origin: started ? saved.origin : null,
    votes: started && saved.votes ? saved.votes : {},
    useTravel: saved.useTravel !== false,
    maxTravel: numberOr(saved.maxTravel, null),
    useRent: saved.useRent !== false,
    maxRent: numberOr(saved.maxRent, null),
    usePop: saved.usePop !== false,
    minPop: numberOr(saved.minPop, null),
  };
}

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function saveSkips() {
  sessionStorage.setItem(SKIP_KEY, JSON.stringify([...skips]));
}

function sessionId() {
  const saved = localStorage.getItem(SESSION_KEY) || "";
  if (/^[0-9a-f-]{36}$/i.test(saved)) return saved;
  const id = crypto.randomUUID();
  localStorage.setItem(SESSION_KEY, id);
  return id;
}

function rotateSession() {
  localStorage.setItem(SESSION_KEY, crypto.randomUUID());
}

function logEvent(kind, extra) {
  try {
    logEventNow(kind, extra);
  } catch (err) {
    /* voting still works if the log cannot be built */
  }
}

function logEventNow(kind, extra) {
  const api = (config.api || "").replace(/\/$/, "");
  if (!api || !bundle || !state.origin) return;
  const ranked = ranking();
  const status = coverage();
  const body = {
    sessionId: sessionId(),
    clientTime: Date.now(),
    kind,
    origin: state.origin,
    filters: filters(),
    votes: state.votes,
    skips: [...skips],
    coverage: {
      nUp: status.nUp,
      nDown: status.nDown,
      separated: status.separated,
      pillarCount: status.pillarCount,
      ready: status.ready,
    },
    top: ranked.filtered.slice(0, 5).map((metro) => ({
      name: metro.name,
      score: Number.isFinite(metro.score) ? Number(metro.score.toFixed(3)) : null,
    })),
    weights: Object.fromEntries(
      bundle.pillars.map((pillar) => [
        pillar,
        Number((ranked.weights[pillar] || 0).toFixed(4)),
      ])
    ),
    ...extra,
  };
  fetch(`${api}/vote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {});
}

function applyBundleDefaults() {
  const constants = bundle.constants;
  if (state.maxTravel == null) state.maxTravel = constants.maxTravelHours;
  if (state.maxRent == null) state.maxRent = constants.maxZoriRent;
  if (state.minPop == null) state.minPop = constants.minPopulation;
}

function filters() {
  return {
    useTravel: state.useTravel,
    maxTravel: state.maxTravel,
    useRent: state.useRent,
    maxRent: state.maxRent,
    usePop: state.usePop,
    minPop: state.minPop,
  };
}

function ranking() {
  const capped = Score.scoreAndFilter(metros, state.votes, state.origin, filters(), bundle);
  if (capped.filtered.length || !state.useTravel) {
    return { ...capped, travelNote: "" };
  }
  const open = Score.scoreAndFilter(
    metros,
    state.votes,
    state.origin,
    { ...filters(), useTravel: false },
    bundle
  );
  const nearest = open.filtered
    .filter((metro) => Number.isFinite(metro.travelHours))
    .sort((a, b) => a.travelHours - b.travelHours || a.name.localeCompare(b.name))
    .slice(0, 12);
  nearest.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  nearest.forEach((metro, index) => {
    metro.neighborRank = index + 1;
  });
  const hours = Number(state.maxTravel);
  const travelNote = nearest.length
    ? `Nothing is within ${hours} hours. Showing the ${nearest.length} nearest.`
    : "";
  return { filtered: nearest, weights: open.weights, travelNote };
}

function coverage() {
  const constants = bundle.constants;
  return Score.voteCoverage(metros, state.votes, bundle.pillars, {
    separatedGap: constants.separatedGap,
    readySeparated: constants.readySeparated,
    readyDecisive: constants.readyDecisive,
    readyMinSide: constants.readyMinSide,
  });
}

function show(name) {
  view = name;
  for (const [key, node] of Object.entries(screens)) {
    node.hidden = key !== name;
  }
}

function formatHours(hours) {
  if (hours == null || !Number.isFinite(hours)) return "";
  return `${hours.toFixed(1)} h drive`;
}

function formatPop(population) {
  if (population == null || !Number.isFinite(population)) return "";
  return `pop ${Math.round(population).toLocaleString("en-US")}`;
}

function formatRent(rent) {
  if (rent == null || !Number.isFinite(rent)) return "";
  return `$${Math.round(rent).toLocaleString("en-US")} rent`;
}

function factLine(metro) {
  return [formatHours(metro.travelHours), formatPop(metro.population), formatRent(metro.rent)]
    .filter(Boolean)
    .join(" · ");
}

function labelOf(pillar) {
  return bundle.labels[pillar] || pillar;
}

function currentSlate(filtered) {
  return Score.suggestVoteSlate(filtered, state.votes, bundle.pillars, {
    universe: metros,
    perBand: 1,
    labels: bundle.labels,
    exclude: skips,
    seed: exploreNonce,
    explore: forceExplore,
  });
}

function pickCard(slate) {
  if (!slate.length) return null;
  for (let step = 0; step < Score.BANDS.length; step += 1) {
    const band = Score.BANDS[(bandCursor + step) % Score.BANDS.length];
    const row = slate.find((item) => item.band === band);
    if (row) {
      bandCursor = Score.BANDS.indexOf(band);
      return row;
    }
  }
  return null;
}

function renderOrigin(query) {
  const needle = (query || "").trim().toLowerCase();
  const list = document.querySelector("#origin-list");
  list.replaceChildren();
  const names = metros
    .map((metro) => metro.name)
    .filter((name) => !needle || name.toLowerCase().includes(needle))
    .sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    if (name === state.origin) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => {
      state.origin = name;
      saveState();
      renderOrigin(document.querySelector("#origin-search").value);
    });
    item.append(button);
    list.append(item);
  }
  if (!needle) {
    const current = list.querySelector("[aria-current='true']");
    if (current) current.scrollIntoView({ block: "center" });
  }
  document.querySelector("#origin-continue").disabled = !state.origin;
}

function showTravelNote(note) {
  const node = document.querySelector("#travel-note");
  node.hidden = !note;
  node.textContent = note || "";
}

function renderVote() {
  const { filtered, travelNote } = ranking();
  showTravelNote(travelNote);
  let slate = currentSlate(filtered);
  let card = pickCard(slate);
  if (!card && skips.size) {
    skips.clear();
    saveSkips();
    bumpExplore();
    forceExplore = true;
    slate = currentSlate(filtered);
    forceExplore = false;
    card = pickCard(slate);
  }
  const status = coverage();
  const progress = document.querySelector("#progress-label");
  progress.textContent = `${status.separated} of ${status.pillarCount} pillars separated`;
  document.querySelector("#progress-bar").style.width =
    `${Math.round((100 * status.separated) / status.pillarCount)}%`;

  const article = document.querySelector("#card");
  const empty = document.querySelector("#card-empty");
  const actions = document.querySelector("#vote .actions");
  if (!card) {
    article.hidden = true;
    empty.hidden = false;
    empty.textContent = filtered.length
      ? "Every city in this filtered list already has a vote."
      : "No cities match these filters.";
    actions.hidden = true;
    return;
  }
  article.hidden = false;
  empty.hidden = true;
  actions.hidden = false;
  const metro = filtered.find((row) => row.name === card.name);
  document.querySelector("#card-band").textContent = BAND_LABEL[card.band] || card.band;
  document.querySelector("#card-name").textContent = card.name;
  document.querySelector("#card-prompt").textContent = card.prompt;
  document.querySelector("#card-facts").textContent = metro ? factLine(metro) : "";
  article.dataset.name = card.name;
}

function topWeighted(weights) {
  return bundle.pillars
    .map((pillar) => ({ pillar, weight: weights[pillar] || 0 }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3)
    .map((row) => labelOf(row.pillar));
}

function renderList() {
  const { filtered, weights, travelNote } = ranking();
  const reveal = listMode !== "all";
  const shown = reveal ? filtered.slice(0, 5) : filtered;
  const status = coverage();
  const voted = Object.values(state.votes).some((value) => Number.parseInt(value, 10));
  document.querySelector("#list-title").textContent = reveal ? "Top 5" : "Your list";
  const early = status.ready ? "" : "Early look. ";
  const categories = voted ? topWeighted(weights).join(" · ") : "Equal weight on every category.";
  const reach = travelNote ? `${travelNote} ` : "";
  document.querySelector("#list-note").textContent = filtered.length
    ? `${reach}${early}Arithmetic mean · ${categories}`
    : "No cities match these filters.";
  const toggle = document.querySelector("#list-mode");
  toggle.hidden = filtered.length <= 5;
  toggle.textContent = reveal ? "Whole list" : "Top 5";
  const list = document.querySelector("#rank-list");
  list.replaceChildren();
  for (const metro of shown) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    const place = document.createElement("span");
    place.className = "place";
    place.textContent = `#${metro.neighborRank}  ${metro.name}`;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = [`score ${metro.score.toFixed(3)}`, factLine(metro)].filter(Boolean).join(" · ");
    button.append(place, meta);
    button.addEventListener("click", () => openDetail(metro.name));
    item.append(button);
    list.append(item);
  }
}

function openDetail(name) {
  const { filtered } = ranking();
  const metro = filtered.find((row) => row.name === name) || metros.find((row) => row.name === name);
  if (!metro) return;
  detailName = name;
  document.querySelector("#detail-name").textContent = metro.name;
  document.querySelector("#detail-facts").textContent = factLine(metro);
  const ranked = bundle.pillars
    .map((pillar) => ({ pillar, value: metro.p[pillar] }))
    .sort((a, b) => b.value - a.value);
  fillPillars("#detail-strong", ranked.slice(0, 3));
  fillPillars("#detail-weak", ranked.slice(-3).reverse());
  show("detail");
}

function fillPillars(selector, rows) {
  const list = document.querySelector(selector);
  list.replaceChildren();
  for (const row of rows) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = labelOf(row.pillar);
    const value = document.createElement("span");
    value.textContent = `${Math.round(row.value * 100)}`;
    item.append(name, value);
    list.append(item);
  }
}

function mountFilters(where) {
  const fields = document.querySelector("#filter-fields");
  if (where === "dialog") {
    document.querySelector("#filters .dialog-actions").before(fields);
    return;
  }
  document.querySelector("#origin-search").before(fields);
}

function render() {
  if (view === "origin") {
    const fields = document.querySelector("#filter-fields");
    if (!fields.contains(document.activeElement)) syncFilterForm();
    renderOrigin(document.querySelector("#origin-search").value);
  }
  if (view === "vote") renderVote();
  if (view === "list") renderList();
  if (view === "detail" && detailName) openDetail(detailName);
}

function cast(name, value) {
  if (value == null) delete state.votes[name];
  else state.votes[name] = value;
  skips.delete(name);
  saveState();
  saveSkips();
  logEvent("vote", { city: name, value });
  bandCursor = (bandCursor + 1) % Score.BANDS.length;
  bumpExplore();
  if (value != null && coverage().ready && view === "vote") {
    listMode = "reveal";
    show("list");
    render();
    return;
  }
  render();
}

function skip(name) {
  skips.add(name);
  saveSkips();
  logEvent("skip", { city: name });
  bandCursor = (bandCursor + 1) % Score.BANDS.length;
  bumpExplore();
  render();
}

function syncFilterForm() {
  document.querySelector("#use-travel").checked = state.useTravel;
  document.querySelector("#max-travel").value = state.maxTravel;
  document.querySelector("#use-rent").checked = state.useRent;
  document.querySelector("#max-rent").value = state.maxRent;
  document.querySelector("#use-pop").checked = state.usePop;
  document.querySelector("#min-pop").value = state.minPop;
}

function readFilterForm() {
  state.useTravel = document.querySelector("#use-travel").checked;
  state.maxTravel = numberOr(document.querySelector("#max-travel").value, state.maxTravel);
  state.useRent = document.querySelector("#use-rent").checked;
  state.maxRent = numberOr(document.querySelector("#max-rent").value, state.maxRent);
  state.usePop = document.querySelector("#use-pop").checked;
  state.minPop = numberOr(document.querySelector("#min-pop").value, state.minPop);
  saveState();
}

function openFilters() {
  mountFilters("dialog");
  syncFilterForm();
  filtersOpen = true;
  document.querySelector("#filters").showModal();
}

document.querySelector("#origin-search").addEventListener("input", (event) => {
  renderOrigin(event.target.value);
});

document.querySelector("#filter-fields").addEventListener("change", () => {
  readFilterForm();
});

document.querySelector("#origin-continue").addEventListener("click", () => {
  if (!state.origin) return;
  readFilterForm();
  state.started = true;
  saveState();
  logEvent("start");
  show(coverage().ready ? "list" : "vote");
  render();
});

function startOver() {
  logEvent("reset");
  rotateSession();
  state.started = false;
  state.origin = null;
  state.votes = {};
  skips.clear();
  bandCursor = 0;
  forceExplore = false;
  exploreNonce = freshNonce();
  sessionStorage.setItem(EXPLORE_KEY, String(exploreNonce));
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(SKIP_KEY);
  show("origin");
  render();
}

document.querySelector("#start-over").addEventListener("click", () => {
  document.querySelector("#filters").close();
  startOver();
});

document.querySelector("#vote-up").addEventListener("click", () => {
  const name = document.querySelector("#card").dataset.name;
  if (name) cast(name, 1);
});

document.querySelector("#vote-down").addEventListener("click", () => {
  const name = document.querySelector("#card").dataset.name;
  if (name) cast(name, -1);
});

document.querySelector("#vote-skip").addEventListener("click", () => {
  const name = document.querySelector("#card").dataset.name;
  if (name) skip(name);
});

document.querySelector("#show-list").addEventListener("click", () => {
  listMode = "reveal";
  show("list");
  render();
});

document.querySelector("#list-mode").addEventListener("click", () => {
  listMode = listMode === "all" ? "reveal" : "all";
  renderList();
});

document.querySelector("#keep-voting").addEventListener("click", () => {
  show("vote");
  render();
});

document.querySelector("#vote-filters").addEventListener("click", openFilters);
document.querySelector("#list-filters").addEventListener("click", openFilters);

let filtersOpen = false;

document.querySelector("#filters").addEventListener("close", () => {
  if (!filtersOpen) return;
  filtersOpen = false;
  readFilterForm();
  mountFilters("origin");
  render();
});

document.querySelector("#change-origin").addEventListener("click", () => {
  readFilterForm();
  document.querySelector("#filters").close();
  show("origin");
  render();
});

document.querySelector("#detail-back").addEventListener("click", () => {
  show("list");
  render();
});

fetch("metros.json")
  .then((response) => {
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  })
  .then((data) => {
    bundle = data;
    metros = data.metros.map((metro) => {
      const percentiles = {};
      data.pillars.forEach((pillar, index) => {
        percentiles[pillar] = metro.p[index];
      });
      return {
        name: metro.name,
        lat: metro.lat,
        lon: metro.lon,
        population: metro.population,
        rent: metro.rent,
        p: percentiles,
      };
    });
    applyBundleDefaults();
    document.querySelector("#boot").hidden = true;
    const known = new Set(metros.map((metro) => metro.name));
    if (state.origin && !known.has(state.origin)) {
      state.origin = null;
      state.started = false;
      state.votes = {};
    }
    show(state.started && state.origin ? (coverage().ready ? "list" : "vote") : "origin");
    render();
  })
  .catch(() => {
    document.querySelector("#boot").textContent =
      "Could not load metros.json. Open this folder with a local web server.";
  });
