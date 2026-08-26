# AGENTS.md — YouTube Speed Per Channel

This document is written for an AI coding agent that will implement future features in this repository **without a human walking it through the codebase first.** Read this entire file before touching any code. It is the single source of truth for architecture, conventions, known issues, and constraints. 
If something in this file conflicts with what you observe in the code, trust the code and treat the mismatch as a documentation out-dated/bug to fix in the same PR.

---

## 1. What this project is

A Chrome extension (Manifest V3) that sets YouTube video playback speed
automatically based on the channel of the video being watched, and
remembers that speed permanently (across browser restarts) per channel.
Channels with no saved speed fall back to a global default speed
(itself configurable, default `1`).

**Stack:** Vanilla JavaScript, HTML, CSS. No framework, no bundler, no
package.json, no build step, no TypeScript, no npm dependencies. Every file in this repo is shipped byte-for-byte to the browser. This is deliberate — keep it this way unless a future task explicitly asks for a build pipeline.

**Target platform:** Chrome, Manifest V3, unpacked/developer-mode install
(not currently published to the Chrome Web Store).

---

## 2. Repository layout

```
youtube-custom-speed-extension/
├── manifest.json     Extension manifest (MV3). Declares permissions,
│                      content script injection, action/popup, icons.
├── content.js         Runs on every youtube.com page. Detects channel +
│                      video, applies/persists the speed, and handles keyboard
│                      shortcuts (Ctrl+↑ / Ctrl+↓ to adjust, Ctrl+0 to clear
│                      the current channel's custom speed). The core logic.
├── background.js      MV3 service worker. Relays speed state to the
│                      toolbar badge (chrome.action).
├── popup.html         UI shown when the toolbar icon is clicked.
├── popup.js           Logic for popup.html: reads current tab state via
│                      messaging, writes channelSpeeds, defaultSpeed, and
│                      speedStep to chrome.storage.local.
├── manage.html         Full-page UI (opened in a new tab) listing every
│                      saved channel speed with search + remove + clear-all.
├── manage.js          Logic for manage.html.
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── AGENTS.md          This file.
└── features.md        Per-feature implementation spec(s) for agents.
    (one features.md may be replaced/renamed per new feature request —
    see "Feature spec convention" below)
```

There is currently **no background service worker**. That matters — see
§7 if the feature you're building needs `chrome.action`, `chrome.tabs`
beyond what `popup.js` already does, `chrome.alarms`, or anything else
that isn't reachable from a content script's execution context.

---

## 3. Runtime architecture

Three independent execution contexts exist today:

```
┌─────────────────────┐        chrome.storage.local        ┌──────────────────┐
│  content.js          │◄──────────────────┬───────────────►│  popup.js         │
│  (isolated world,    │        (async get/set, shared       │  (extension page, │
│  injected into every │         key-value store, persists   │  opens on icon    │
│  youtube.com tab)    │         across browser restarts)    │  click)           │
└──────────┬───────────┘                   │                 └────────┬─────────┘
           │                               │                          │
           │  chrome.runtime.sendMessage   │                          │
           │  (SPEED_STATE)                │                          │
           │                               ▼                          │
           │                     ┌──────────────────┐                 │
           │                     │  background.js   │                 │
           │                     │  (service worker)│                 │
           │                     └────────┬─────────┘                 │
           │                              │                           │
           │                              │ chrome.action             │
           │                              ▼ (badge)                   │
           │                                                          │
           │  chrome.runtime.sendMessage / onMessage                  │
           │  (GET_STATE, APPLY_SPEED)                                │
           └────────────────────────────────────────────────────────►│
                                                                       │
                                                          chrome.tabs.create
                                                                       │
                                                                       ▼
                                                          ┌──────────────────┐
                                                          │  manage.js        │
                                                          │  (extension page, │
                                                          │  own tab)         │
                                                          └──────────────────┘
```

- **content.js** is the only context that touches the actual `<video>`
  element and the YouTube DOM. It is injected fresh into every
  `youtube.com` tab/frame that matches the content script's `matches`
  pattern (currently top frame only — `all_frames: false`).
- **background.js** is a persistent (on-demand) MV3 service worker. It
  cannot touch the DOM. It listens for `SPEED_STATE` messages from
  `content.js` to update the toolbar badge and monitors tab updates
  to clear the badge when navigating away from YouTube.
- **popup.js** and **manage.js** never touch the YouTube page directly.
  They read/write `chrome.storage.local` and, in popup.js's case, message
  the active tab's content script to ask "what channel/speed is currently
  showing" (`GET_STATE`) or to tell it "storage changed, re-apply now"
  (`APPLY_SPEED`).
- **chrome.storage.local** is the only shared state. There is no
  in-memory cache anywhere — every read goes to the storage API. See §8
  (Known issues) for why that's a deliberate call-out, not an oversight.

---

## 4. Data model (chrome.storage.local schema)

Three top-level keys, all optional (treat missing as empty/default):

```jsonc
{
  "channelSpeeds": {
    "Some Channel Name": 1.5,
    "Another Channel":   2
  },
  "defaultSpeed": 1,
  "speedStep": 0.25
}
```

- `channelSpeeds` — plain object. **Key is the channel's display name as a
  string, exactly as scraped from the DOM** (see §6 — this is a known
  fragility, not a stable ID). Value is a `number` (playback rate, e.g.
  `0.25`–`3`, in `0.25` increments in the current UI, but nothing enforces
  that at the storage layer — any float is technically valid).
- `defaultSpeed` — plain `number`. Applied to any channel with no entry
  in `channelSpeeds`. Defaults to `1` if the key is absent.
- `speedStep` — plain `number` (`0.25`, `0.5`, or `1`). Step size applied
  per press of the keyboard shortcuts (`Ctrl+↑` / `Ctrl+↓`). Defaults to `0.25`
  if absent.

Lookup rule (implemented in `content.js`, `getSpeedForChannel()`):
`channelSpeeds[channel]` if present, else `defaultSpeed`, else `1`.

If you add new persisted state for a feature, **add it as a new top-level
key**, don't nest it inside `channelSpeeds` or `defaultSpeed`. Keeping keys
flat and independently readable/writable avoids read-modify-write races
between `popup.js`, `manage.js`, and any future page touching storage
concurrently (storage.local has no transactions — last write wins).

---

## 5. Message-passing contract

All messages go through `chrome.runtime.sendMessage` /
`chrome.tabs.sendMessage` + `chrome.runtime.onMessage.addListener`.
`content.js` is currently the only message *receiver*. `popup.js` is
currently the only message *sender*.

| Type            | Sender  → Receiver         | Payload sent            | Response                                                    |
|-----------------|-----------------------------|--------------------------|---------------------------------------------------------------|
| `GET_STATE`     | popup.js → content.js       | `{ type: 'GET_STATE' }`  | `{ channel: string\|null, currentRate: number\|null }`       |
| `APPLY_SPEED`   | popup.js → content.js       | `{ type: 'APPLY_SPEED' }`| none (fire-and-forget) |
| `SPEED_STATE`   | content.js → background.js | `{ type: 'SPEED_STATE', channel: string\|null, speed: number\|null }` | none (fire-and-forget) |

Convention: message objects always have a `type` string field. When adding
a new message type, add a row to this table in the same PR — this table is
expected to be exhaustive and current.

`chrome.tabs.sendMessage` will fail (via `chrome.runtime.lastError`) if the
target tab has no content script loaded (e.g. tab isn't youtube.com, or
page hasn't finished injecting yet). `popup.js`'s `getState()` already
handles this by resolving `null` — always follow that pattern, never let
an unhandled `lastError` throw.

---

## 6. Channel & video detection (content.js)

```js
const CHANNEL_SELECTORS = [ /* ordered list of CSS selectors, first match wins */ ];
function getChannelName() { ... }   // returns string|null
function getVideo() { ... }          // returns HTMLVideoElement|null
```

YouTube's DOM structure for the channel-name element has changed multiple
times historically and differs slightly between watch pages, Shorts, and
embedded contexts. `CHANNEL_SELECTORS` is an ordered fallback list —
**do not delete existing selectors when adding a new one**; append instead,
so older layouts still resolve. If you discover a new/changed selector
during a future task, add it to the array and note in your PR why (which
page type / which YouTube experiment triggered it).

There is currently **no Shorts-specific handling** and **no stable channel
ID** (only the display name string is used, see §4). Both are candidates
for future features but are explicitly out of scope unless a
`features.md` spec says otherwise.

---

## 7. Speed application internals

```js
async function getSpeedForChannel(channel) { ... }  // storage → number
async function applySpeed() { ... }                   // orchestrates the above, sets video.playbackRate
```

`applySpeed()` sets `video.playbackRate` **directly on the DOM element**.
It does **not** go through YouTube's own internal player API
(`document.querySelector('#movie_player').setPlaybackRate(...)`). This is
a known, accepted limitation — see §8, item 1.

**Chrome extension API availability reminder for whoever builds the next
feature:** `content.js` runs in an *isolated world* with access to the
DOM of the page and a subset of extension APIs (`chrome.runtime`,
`chrome.storage`), but **not** `chrome.action`, `chrome.tabs` (beyond what
the page itself can infer), or most other privileged extension APIs. If a
feature needs those, it needs a **background service worker** relaying
messages. `background.js` handles badge updates via `chrome.action`. Do
not attempt to call `chrome.action.*` from `content.js`; it will throw or
silently be `undefined` depending on context.

---

## 8. Known issues / tech debt

These are real, currently-shipping behaviors. Do not "fix" them as a side
effect of an unrelated feature PR unless the feature spec explicitly asks
you to — call them out instead so a human can decide whether to bundle the
fix. Each is documented in more depth in prior design discussion; summarized here:

1. **UI desync with YouTube's own speed menu.** Because `applySpeed()`
   mutates `video.playbackRate` directly instead of calling
   `#movie_player`'s own `setPlaybackRate()` API, YouTube's Settings →
   Playback speed menu keeps showing "Normal" even when actual playback is
   sped up. Fix: switch to the player API. Not yet done because it
   changes the trust boundary (depends on an undocumented internal
   YouTube API that could change without notice).

2. **Manual speed changes via YouTube's own control get silently
   reverted.** `content.js`'s `ratechange` listener treats every rate
   change it didn't itself trigger as something to correct back to the
   stored value — including a user's own manual change via YouTube's UI.
   Fix requires distinguishing "YouTube reset the rate on us" (e.g. after
   an ad) from "the user deliberately changed it" (arguably should update
   storage instead of overwriting the user). Not yet implemented.

3. **`MutationObserver` scope is broad.** It observes
   `document.documentElement` with `{ childList: true, subtree: true }` —
   effectively all DOM churn on the page (live chat, comments,
   recommendations, ad slots). This is a real, non-zero CPU cost on a
   mutation-heavy page like YouTube. A narrower target (a specific
   player/container element) or debouncing would reduce it. Not yet done.

4. **No in-memory storage cache.** Every `applySpeed()` call re-reads
   `chrome.storage.local` from scratch, even though four different
   triggers can call it in quick succession (nav events, observer,
   ratechange, init retry loop). Cheap individually, adds up under churn.
   Not yet implemented.

5. **Channel identity is a display-name string, not a stable ID** (see
   §6). If a channel renames itself, the stored speed silently stops
   applying. No migration path exists.

If your feature naturally touches one of these (e.g., a badge feature
needs to read `applySpeed()`'s output — see `features.md`), reference the
relevant item number in your PR description so reviewers know it was seen,
not missed.

---

## 9. Conventions & guardrails

- **No frameworks, no bundler, no transpilation.** Every `.js` file must
  run as-is in a Chrome MV3 content script / extension page context
  (modern ES2020+ syntax is fine — Chrome's shipping engine supports it —
  but no JSX, no imports of npm packages, no `<script type="module">`
  unless you also update `manifest.json` accordingly and have a real
  reason).
- **No inline event handlers** (`onclick="..."` in HTML). Always
  `addEventListener` / `element.onclick = fn` from the paired `.js` file.
  MV3's default extension-page CSP disallows inline `<script>` execution
  in some contexts; keep JS in `.js` files, not `<script>` blocks in HTML,
  except the single `<style>` blocks (CSS is fine inline).
- **CSS lives in a `:root { --token: value; }` block at the top of each
  page's own `<style>` tag** (see `popup.html`, `manage.html`). Don't
  introduce a shared external stylesheet unless a feature specifically
  needs to share styling across 3+ pages — with only two/three small
  pages, a shared file is premature abstraction.
- **New full-page UI (like `manage.html`) is opened via
  `chrome.tabs.create({ url: chrome.runtime.getURL('yourpage.html') })`**
  from `popup.js` or a background worker — never via `window.open()` with
  a hardcoded path, and no `web_accessible_resources` manifest entry is
  needed for pages the extension opens on itself (only needed if a
  *web page* — not the extension itself — needs to load the resource).
- **Async/await preferred** over raw `.then()` chains for storage and
  messaging calls, matching the existing style in `popup.js`/`manage.js`.
- **Never widen `host_permissions` or `permissions`** beyond what a
  feature actually needs, and always state in your PR description exactly
  why each new permission is required. Current permissions
  (`storage`, host permission for `*://*.youtube.com/*`) are intentionally
  minimal.
- **Manifest changes require a version bump** in `manifest.json`
  (`"version"`), following semver-ish convention: patch for
  bugfixes/internal changes, minor for new user-facing features.
- **Auto-save on change vs. Explicit save button:** Controls like setting speed
  for a channel or setting default speed use explicit save buttons because they
  have scoped targets and distinct user intents. Global settings with a small
  fixed set of options (like `speedStep`) use the "auto-save on change" pattern
  directly on the form field `change` event.

---

## 9.1 Platform notes

- **macOS OS-level keybindings:** On macOS, `Ctrl+↑` and `Ctrl+↓` are bound at the
  operating system level to Mission Control / App Exposé by default. The OS
  intercepts these key combinations before Chrome receives them, so the shortcut
  will not fire on macOS unless the user customizes their macOS System Settings keybindings.

- **`Ctrl+0` collides with Chrome's own "reset zoom to 100%" shortcut**, on every
  OS Chrome runs on (not just macOS). `content.js`'s capture-phase listener
  calls `event.preventDefault()` / `event.stopPropagation()` before Chrome's
  own accelerator handling runs, the same approach already relied on for
  `Ctrl+↑` / `Ctrl+↓` intercepting the page-scroll default. This is expected to
  suppress the zoom reset, but it has not been confirmed against every Chrome
  version — verify manually (§11) that pressing `Ctrl+0` on a video page clears
  the saved speed *without* also resetting the page's zoom level. If a future
  Chrome release stops honoring `preventDefault()` for this accelerator, the two
  actions will visibly conflict and the shortcut key would need to change.

---

## 10. Permissions currently declared

```jsonc
"permissions": ["storage", "tabs"],
"host_permissions": ["*://*.youtube.com/*"]
```

- `storage` → `chrome.storage.local` (and would cover `.sync` if ever
  used, though nothing uses `.sync` today — see the trade-off note left
  in prior project history: local was chosen over sync deliberately for
  quota headroom, at the cost of no cross-device sync).
- `tabs` → used in `background.js` to detect when a tab navigates away
  from YouTube so the badge can be cleared.
- Host permission scoped to YouTube only → content script injection +
  ability to read tab URLs *for YouTube tabs only*.

`chrome.action` (toolbar icon, popup, badge) does **not** require a
`permissions` array entry — it's implicitly available to any extension
that declares an `"action"` key in the manifest, which this one already
does. But `chrome.action` is **only callable from an extension page or a
background service worker**, not from `content.js` (see §7).

---

## 11. Testing / validation loop (do this before considering any change done)

1. `python3 -c "import json; json.load(open('manifest.json'))"` — manifest
   must be valid JSON or Chrome will refuse to load the extension.
2. `node --check <file>.js` for every `.js` file you touched — catches
   syntax errors before you burn a browser reload cycle.
3. Load/reload: open `chrome://extensions`, enable Developer mode, "Load
   unpacked" (first time) pointing at this folder, or click the reload
   icon on the extension's card (after any change).
4. Open a real YouTube video page (a fresh navigation, not just relying on
   a cached tab) and check:
   - The page's own DevTools console for errors thrown by `content.js`.
   - If your feature touches a background service worker, click
     "service worker" (or "Inspect views: service worker") on the
     extension's card in `chrome://extensions` to open *its* console —
     errors there are invisible from the page console.
5. Exercise the actual feature manually per its acceptance criteria (see
   the relevant `features.md`).

There is no automated test suite in this repo. Do not assume one exists;
manual verification per the steps above is the current bar.

---

## 12. Feature spec convention

New features are specified in a `features.md` file at the repo root
before implementation, written to be executable by an agent with no other
context beyond this file and that one. When a feature is completed:

1. Update this file (`AGENTS.md`) — repository layout, architecture
   diagram, data model, message contract table, and known-issues list —
   to reflect the new reality. Treat stale docs here as a bug.
2. Remane the completed `features.md` (e.g. `features-speed_badge-done.md`) and 
   note the shipped feature in this file's history, so the next feature's spec doesn't collide with it. Keep exactly one *active* `features.md` describing
   the features currently being built.

---

## 13. Non-goals (do not do these without an explicit task asking for them)

- Publishing to the Chrome Web Store / adding a `.crx` packaging step.
- Adding `chrome.storage.sync` for cross-device sync.
- Adding a stable channel-ID-based key (would require scraping/using
  YouTube's internal data layer or an API call — bigger scope than it
  sounds).
- Rewriting in TypeScript or introducing a build step.
- Fixing the known issues in §8 as a drive-by inside an unrelated feature
  PR — flag them, don't silently fix them.

---

## 14. Shipped feature history

- **`Ctrl+0` clear-custom-speed shortcut.** Added a `content.js` keydown
  handler (capture phase, same pattern as the existing `Ctrl+↑`/`Ctrl+↓`
  handler) that deletes the current channel's entry from `channelSpeeds`
  and re-applies speed, falling back to `defaultSpeed`. No new storage key,
  no new message type — reuses the existing `SPEED_STATE` badge-update path
  via `applySpeed()`. Matches `popup.js`'s pre-existing "Clear custom speed
  for this channel" button, which now has a keyboard equivalent. See §9.1
  for the `Ctrl+0` vs. Chrome zoom-reset caveat. No active `features.md`
  existed for this change; it was scoped and implemented directly.
