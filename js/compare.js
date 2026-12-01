import { fetchMediaList, searchUsers } from "./anilist.js";
import { entryStatusLabel, STATUS_OPTIONS } from "./filters.js";

const CACHE_KEY = "anime-genie:compare-lists:v1";
const CACHE_TTL = 60 * 60 * 1000;
const CACHE_LIMIT = 8;
const PAGE_SIZE = 50;
const STATUSES = [...STATUS_OPTIONS.map(({ value }) => value), "REPEATING"];

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));

function readCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
    return new Map(Object.entries(saved).filter(([, item]) =>
      item?.expires > Date.now() && Array.isArray(item.entries) &&
      item.entries.every((entry) => typeof entry?.cover === "string")
    ));
  } catch {
    return new Map();
  }
}

const listCache = readCache();

async function getList(user, type, onProgress) {
  const key = user.id + ":" + type;
  const cached = listCache.get(key);
  if (cached?.expires > Date.now()) return cached.entries;

  const source = await fetchMediaList(user.id, type, onProgress);
  const entries = new Map();
  for (const { media, status, progress } of source) {
    if (!Number.isSafeInteger(media.id) || entries.has(media.id)) continue;
    entries.set(media.id, {
      id: media.id,
      title: media.title?.english || media.title?.romaji || media.title?.native || "Untitled",
      cover: media.coverImage?.large || media.coverImage?.extraLarge || "",
      total: (type === "ANIME" ? media.episodes : media.chapters) ?? null,
      status,
      progress: progress ?? 0,
    });
  }

  const result = [...entries.values()];
  const now = Date.now();
  listCache.set(key, { expires: now + CACHE_TTL, entries: result });
  const newest = [...listCache]
    .filter(([, item]) => item.expires > now)
    .sort(([, a], [, b]) => b.expires - a.expires)
    .slice(0, CACHE_LIMIT);

  listCache.clear();
  for (const [cacheKey, item] of newest) listCache.set(cacheKey, item);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(listCache)));
  } catch {
    // Keep the same lists in memory if browser storage is unavailable or full.
  }
  return result;
}

function buildRows(left, right) {
  const titles = new Map(left.map((entry) => [entry.id, { left: entry }]));
  for (const entry of right) {
    titles.set(entry.id, { ...titles.get(entry.id), right: entry });
  }

  return [...titles.values()].map(({ left, right }) => ({
    left,
    right,
    media: left ?? right,
    differentProgress: Boolean(left && right && left.progress !== right.progress),
    group: left && right ? "shared" : left ? "left" : "right",
  })).sort((a, b) => a.media.title.localeCompare(b.media.title, undefined, {
    sensitivity: "base",
  }));
}

function progressCell(entry, type) {
  if (!entry) return '<span class="compare-missing">Not on list</span>';
  const label = entry.status ? entryStatusLabel(entry.status, type) : "Unknown status";
  const total = entry.total ? " / " + entry.total : "";
  const unit = type === "ANIME" ? "eps" : "ch";
  return `<span class="compare-status" data-status="${esc(entry.status)}">${esc(label)}</span>
    <span class="compare-progress">${esc(entry.progress + total + " " + unit)}</span>`;
}

function profileAvatar(user) {
  const avatar = user.avatar?.large || user.avatar?.medium;
  return avatar
    ? `<img class="compare-avatar" src="${esc(avatar)}" alt="" loading="lazy">`
    : `<span class="compare-avatar compare-avatar-fallback" aria-hidden="true">${esc(user.name.slice(0, 1))}</span>`;
}

function profileCard(user, index, selected = false) {
  const anime = user.statistics?.anime?.count ?? 0;
  const manga = user.statistics?.manga?.count ?? 0;
  const details = `
    ${profileAvatar(user)}
    <span class="compare-profile-details">
      <strong>${esc(user.name)}</strong>
      <span class="compare-profile-stats">Anime: ${anime.toLocaleString()} · Manga: ${manga.toLocaleString()}</span>
    </span>`;
  return `
    <div class="compare-profile-card rounded-2xl border p-3 transition ${
      selected
        ? "border-emerald-400/60 bg-emerald-400/10 shadow-glow"
        : "border-white/10 bg-white/[.025] hover:border-emerald-400/40 hover:bg-white/[.05]"
    }">
      ${selected
        ? `<div class="compare-profile-option">${details}</div>`
        : `<button type="button" class="compare-profile-option" data-compare-pick="${index}">${details}</button>`}
      <div class="compare-profile-actions">
        ${selected ? '<span class="shrink-0 rounded-full bg-emerald-400/15 px-3 py-1 text-xs font-semibold text-emerald-200">Selected</span>' : ""}
        <a href="https://anilist.co/user/${encodeURIComponent(user.name)}/" target="_blank" rel="noopener noreferrer" aria-label="View ${esc(user.name)} on AniList">Profile ↗</a>
      </div>
    </div>`;
}

function summary(user, entries, type) {
  const unit = type === "ANIME" ? "episodes logged" : "chapters logged";
  const progress = entries.reduce((total, entry) => total + entry.progress, 0);
  return `<div class="compare-summary-card">
    ${profileAvatar(user)}
    <div>
      <h3>${esc(user.name)}</h3>
      <p>${entries.length.toLocaleString()} ${entries.length === 1 ? "title" : "titles"} <span aria-hidden="true">·</span> ${progress.toLocaleString()} ${unit}</p>
    </div>
  </div>`;
}

function statusSelect(id, user, type) {
  const options = STATUSES.map((status) => {
    const label = status === "ALL" ? "All statuses" : entryStatusLabel(status, type);
    return `<option value="${status}">${label}</option>`;
  }).join("");
  return `<label for="${id}">
    <span>${esc(user.name)} status</span>
    <select class="app-select" id="${id}">${options}</select>
  </label>`;
}

function renderReport(target, users, type, lists) {
  const [left, right] = lists;
  const rows = buildRows(left, right);
  const shared = left.length + right.length - rows.length;
  const groups = [
    ["all", "All titles", rows.length],
    ["shared", "Shared", shared],
    ["left", "Only " + users[0].name, left.length - shared],
    ["right", "Only " + users[1].name, right.length - shared],
  ];
  target.innerHTML = `
    <section class="glass compare-report" aria-labelledby="compare-heading">
      <h2 id="compare-heading">${type === "ANIME" ? "Anime" : "Manga"} comparison</h2>
      <div class="compare-summaries">${summary(users[0], left, type)}${summary(users[1], right, type)}</div>
      <div class="compare-groups" role="group" aria-label="Title overlap">
        ${groups.map(([value, label, count]) => `
          <button type="button" class="chip" data-compare-group="${value}" aria-pressed="${value === "all"}">
            ${esc(label)} <span>${count.toLocaleString()}</span>
          </button>`).join("")}
      </div>
      <div class="compare-filters">
        ${statusSelect("compare-left-status", users[0], type)}
        ${statusSelect("compare-right-status", users[1], type)}
        <label for="compare-progress">
          <span>Progress on shared titles</span>
          <select class="app-select" id="compare-progress">
            <option value="all">Any progress</option>
            <option value="same">Same progress</option>
            <option value="different">Different progress</option>
          </select>
        </label>
      </div>
      <div class="compare-table-wrap" tabindex="0" role="region" aria-label="Title comparison">
        <table class="compare-table">
          <thead><tr>
            <th scope="col">Title</th>
            <th scope="col">${esc(users[0].name)}</th>
            <th scope="col">${esc(users[1].name)}</th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
      <div class="compare-pagination">
        <p data-compare-count role="status"></p>
        <div>
          <button type="button" class="compare-button" data-compare-page="prev">Previous</button>
          <button type="button" class="compare-button" data-compare-page="next">Next</button>
        </div>
      </div>
    </section>`;

  const groupButtons = [...target.querySelectorAll("[data-compare-group]")];
  const leftStatus = target.querySelector("#compare-left-status");
  const rightStatus = target.querySelector("#compare-right-status");
  const progress = target.querySelector("#compare-progress");
  const body = target.querySelector("tbody");
  const count = target.querySelector("[data-compare-count]");
  const prev = target.querySelector('[data-compare-page="prev"]');
  const next = target.querySelector('[data-compare-page="next"]');
  let group = "all";
  let page = 0;

  function renderPage() {
    const filtered = rows.filter((row) => {
      if (group !== "all" && row.group !== group) return false;
      if (leftStatus.value !== "ALL" && row.left?.status !== leftStatus.value) return false;
      if (rightStatus.value !== "ALL" && row.right?.status !== rightStatus.value) return false;
      if (progress.value === "all") return true;
      if (row.group !== "shared") return false;
      return progress.value === "different" ? row.differentProgress : !row.differentProgress;
    });
    const start = page * PAGE_SIZE;
    const visible = filtered.slice(start, start + PAGE_SIZE);
    body.innerHTML = visible.length ? visible.map(({ media, left, right, group, differentProgress }) => {
      const missing = group !== "shared";
      const markerLabel = missing ? "Not on one list" : "Different progress";
      return `
        <tr>
          <th scope="row">
            <a class="compare-title" href="https://anilist.co/${type.toLowerCase()}/${media.id}" target="_blank" rel="noopener noreferrer">
              ${missing || differentProgress
                ? `<span class="compare-row-marker" data-marker="${missing ? "missing" : "different"}" role="img" aria-label="${markerLabel}" title="${markerLabel}"></span>`
                : ""}
              ${media.cover
                ? `<img class="compare-poster" src="${esc(media.cover)}" alt="" loading="lazy">`
                : '<span class="compare-poster" aria-hidden="true"></span>'}
              <span>${esc(media.title)}</span>
            </a>
          </th>
          <td>${progressCell(left, type)}</td>
          <td>${progressCell(right, type)}</td>
        </tr>`;
    }).join("") : '<tr><td colspan="3" class="compare-empty">No titles match these filters.</td></tr>';

    count.textContent = filtered.length
      ? `${start + 1}–${start + visible.length} of ${filtered.length.toLocaleString()} ${filtered.length === 1 ? "title" : "titles"}`
      : "0 titles";
    prev.disabled = page === 0;
    next.disabled = start + PAGE_SIZE >= filtered.length;
  }

  function restart() {
    page = 0;
    renderPage();
  }

  for (const button of groupButtons) {
    button.addEventListener("click", () => {
      group = button.dataset.compareGroup;
      for (const other of groupButtons) other.setAttribute("aria-pressed", String(other === button));
      progress.disabled = group === "left" || group === "right";
      if (progress.disabled) progress.value = "all";
      restart();
    });
  }
  for (const filter of [leftStatus, rightStatus, progress]) filter.addEventListener("change", restart);
  prev.addEventListener("click", () => { page--; renderPage(); });
  next.addEventListener("click", () => { page++; renderPage(); });
  renderPage();
}

function initializeCompare(panel) {
  const setup = panel.querySelector("#compare-setup");
  const submit = panel.querySelector("#compare-submit");
  const message = panel.querySelector("#compare-message");
  const results = panel.querySelector("#compare-results");
  const profiles = [null, null];
  let busy = false;

  function updateSetup() {
    const [left, right] = profiles;
    const duplicate = left && right && left.id === right.id;
    submit.disabled = busy || !left || !right || Boolean(duplicate);
    message.textContent = duplicate ? "Choose two different AniList profiles." : "";
    results.innerHTML = "";
  }

  for (const form of panel.querySelectorAll("[data-compare-profile]")) {
    const slot = Number(form.dataset.compareProfile);
    const input = form.querySelector("input");
    const matches = form.querySelector("[data-compare-matches]");
    const status = form.querySelector("[data-compare-profile-message]");
    let request = 0;
    let users = [];

    function resetSelection() {
      profiles[slot] = null;
      users = [];
      matches.innerHTML = "";
      updateSetup();
    }

    input.addEventListener("input", () => {
      request++;
      resetSelection();
      status.textContent = "";
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const term = input.value.trim();
      if (!term || busy) return;

      const currentRequest = ++request;
      resetSelection();
      status.textContent = "Searching AniList…";

      try {
        const found = await searchUsers(term);
        if (currentRequest !== request) return;
        users = found;
        matches.innerHTML = users.map((user, index) => profileCard(user, index)).join("");
        status.textContent = users.length ? "Choose a profile." : "No matching AniList profiles.";
      } catch (error) {
        if (currentRequest === request) status.textContent = error.message || "Could not search AniList.";
      }
    });

    matches.addEventListener("click", (event) => {
      const button = event.target.closest("[data-compare-pick]");
      const user = button && users[Number(button.dataset.comparePick)];
      if (!user || busy) return;
      profiles[slot] = user;
      input.value = user.name;
      matches.innerHTML = profileCard(user, null, true);
      status.textContent = "";
      input.focus();
      updateSetup();
    });
  }

  for (const radio of setup.querySelectorAll('[name="compare-type"]')) {
    radio.addEventListener("change", updateSetup);
  }

  submit.addEventListener("click", async () => {
    if (submit.disabled) return;

    const type = setup.querySelector('[name="compare-type"]:checked').value;
    busy = true;
    updateSetup();
    setup.disabled = true;

    try {
      const lists = [];
      for (const user of profiles) {
        message.textContent = "Loading " + user.name + "'s list…";
        const entries = await getList(user, type, (_chunk, _more, count) => {
          message.textContent = "Loading " + user.name + "'s list… " + count.toLocaleString() + " entries";
        });
        lists.push(entries);
      }

      renderReport(results, profiles, type, lists);
      message.textContent = "Lists are stored in this browser for up to one hour.";
    } catch (error) {
      message.textContent = error.message || "Could not load these AniList lists.";
    } finally {
      busy = false;
      setup.disabled = false;
      submit.disabled = false;
    }
  });
}

const panel = document.querySelector("#compare-view");
if (panel) initializeCompare(panel);
