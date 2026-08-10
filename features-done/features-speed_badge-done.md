# Feature spec: Current Playing Speed Badge

**Status:** not yet implemented. This is the active feature spec.
**Read `AGENTS.md` first** — this document assumes you already know the
repository layout, data model, message contract, and conventions
described there. It is not repeated in full here, only where a specific
detail matters for this feature.

---

## 1. User story

> As a user with several YouTube tabs open, I want to see each tab's
> current playback speed directly on the extension's toolbar icon,
> without clicking it, so I don't have to open the popup just to check
> whether a channel's custom speed is active.

## 2. Acceptance criteria (all must be true when done)

- [ ] When a YouTube tab is playing a video, the extension's toolbar icon
      shows a badge with the currently-applied playback speed for that
      tab (e.g. `1.5`, `2`, `0.75`).
- [ ] The badge is **per-tab** — two YouTube tabs playing different
      channels with different speeds show different badges when each is
      the active tab.
- [ ] The badge reflects the *actual applied* speed, i.e. whatever
      `applySpeed()` in `content.js` computed (custom channel speed if
      set, otherwise the global default) — not a value independently
      recomputed elsewhere.
- [ ] The badge is empty (no badge) on a YouTube tab where no video is
      currently detected (e.g. the homepage, a search results page, a
      channel's "Videos" tab before a video loads).
- [ ] The badge is empty on any tab that is not on `youtube.com`,
      including a tab that *was* previously on YouTube and navigated away.
- [ ] Badge updates happen automatically as the user navigates between
      videos/channels within YouTube's SPA — no popup interaction
      required to trigger an update.
- [ ] No new errors appear in either the page console or the extension's
      background service worker console under normal use.
- [ ] `manifest.json` remains valid JSON and the extension loads cleanly
      via "Load unpacked" / reload with no manifest warnings.
- [ ] Existing features (popup speed controls, manage page) continue to
      work unchanged — this feature is additive.

## 3. Why this requires a new architectural piece

Per `AGENTS.md` §7 and §10: `chrome.action` (the API that controls
toolbar badges — `setBadgeText`, `setBadgeBackgroundColor`) is **not
callable from a content script**. `content.js` runs in an isolated world
attached to the page; it does not have access to `chrome.action`.

This repo currently has **no background service worker**. You must add
one. It will act purely as a message relay: `content.js` computes the
speed (it already does — no new detection logic needed), sends a small
message describing current state, and the new `background.js` calls
`chrome.action.setBadgeText`/`setBadgeBackgroundColor` for the sending
tab.

## 4. File changes checklist

| File | Change |
|---|---|
| `manifest.json` | Add `"background": { "service_worker": "background.js" }`. Add `"tabs"` to `"permissions"` (justification: §6 below). Bump `"version"` (patch → e.g. `1.1.0`, this is a new feature, minor bump). |
| `background.js` | **New file.** Message listener + badge-setting logic + tab-navigation cleanup listener. |
| `content.js` | Add a small helper that sends the current `{ channel, speed }` (or a "no video" signal) to the background worker, called from inside `applySpeed()`. No changes to detection logic. |
| `popup.html`, `popup.js`, `manage.html`, `manage.js`, icons | **No changes needed.** This feature does not touch the popup or manage UI. |

---

## 5. Message contract addition

Add exactly one new message type. Document it in `AGENTS.md`'s message
table (§5 of that file) when you're done — this spec pre-fills what that
row should say:

| Type | Sender → Receiver | Payload | Response |
|---|---|---|---|
| `SPEED_STATE` | content.js → background.js | `{ type: 'SPEED_STATE', channel: string\|null, speed: number\|null }` | none (fire-and-forget) |

- `channel: null, speed: null` means "no video currently detected on this
  page" — background.js should clear the badge for that tab.
- `channel` may legitimately be `null` while `speed` is a real number in
  one specific case: a video element exists but the channel name
  couldn't be scraped yet (DOM not fully rendered, or mid-ad-transition).
  **Do not clear the badge in that case** — see §7, edge case table, row
  "channel briefly undetectable." Only clear when there's genuinely no
  video (`speed === null`).
- `background.js` gets the sending tab's ID from the `sender` argument
  Chrome automatically provides to `chrome.runtime.onMessage` listeners
  (`sender.tab.id`) — content scripts do not need to include their own
  tab ID in the payload; they usually can't know it directly anyway.

---

## 6. `manifest.json` changes — exact diff

Add these two things to the existing manifest:

```jsonc
{
  // ...existing keys unchanged...
  "permissions": ["storage", "tabs"],   // "tabs" is new
  "background": {
    "service_worker": "background.js"  // new key
  },
  "version": "1.1.0"                     // bumped from 1.0.0
  // ...rest unchanged...
}
```

**Why `"tabs"` is needed:** to reliably clear a stale badge when a tab
navigates away from `youtube.com` to some other site, `background.js`
needs to read `tab.url` inside a `chrome.tabs.onUpdated` listener. Per
`AGENTS.md` §10, `tab.url` is only populated if the extension has either
the `"tabs"` permission or a host permission matching that URL — and this
extension's host permission is (correctly) scoped to YouTube only, so it
can't see the *destination* URL without `"tabs"`. This is the minimum
permission that makes the "clear badge when leaving YouTube" requirement
work. Do not add `"tabs"` unless you're using it for exactly this — if a
future refactor removes the need, remove the permission too.

`chrome.action` itself needs no permissions entry (already true today,
see `AGENTS.md` §10) — only the new `"tabs"` entry is required.

---

## 7. `background.js` — reference implementation

This is a complete, working reference. Adapt naming/structure to taste,
but the logic must cover every case below.

```js
// background.js
// MV3 service worker. Relays speed state from content.js into a
// per-tab toolbar badge via chrome.action, which content scripts
// cannot call directly.

const BADGE_COLOR_CUSTOM = '#065fd4';   // matches popup accent color
const BADGE_COLOR_DEFAULT = '#909090';  // muted gray: "this is the fallback default speed, not a per-channel override"
const BADGE_TEXT_COLOR = '#ffffff';

function formatSpeedForBadge(speed) {
  if (speed === null || speed === undefined) return '';
  // Whole numbers: no decimal. Otherwise: trim trailing zeros, keep it short.
  if (Number.isInteger(speed)) return String(speed);
  let text = speed.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  // Defensive cap: Chrome's badge area reliably fits ~4 characters.
  return text.length > 4 ? text.slice(0, 4) : text;
}

async function setBadgeForTab(tabId, channel, speed) {
  if (speed === null || speed === undefined) {
    await chrome.action.setBadgeText({ text: '', tabId });
    return;
  }
  const text = formatSpeedForBadge(speed);
  await chrome.action.setBadgeText({ text, tabId });

  // Color hint: is this a per-channel override, or just the global default?
  // We don't know that here without re-reading storage — keep it simple
  // and correct rather than clever: read storage once per update.
  const { channelSpeeds } = await chrome.storage.local.get(['channelSpeeds']);
  const isCustom = !!(channel && channelSpeeds && Object.prototype.hasOwnProperty.call(channelSpeeds, channel));
  await chrome.action.setBadgeBackgroundColor({
    color: isCustom ? BADGE_COLOR_CUSTOM : BADGE_COLOR_DEFAULT,
    tabId
  });
  await chrome.action.setBadgeTextColor?.({ color: BADGE_TEXT_COLOR, tabId }); // optional API, guard for older Chrome

  // Tooltip: helpful on hover, and gives full precision even when the
  // badge text is truncated.
  const title = channel
    ? `YouTube Speed Per Channel — ${channel}: ${speed}x`
    : `YouTube Speed Per Channel — ${speed}x`;
  await chrome.action.setTitle({ title, tabId });
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'SPEED_STATE') return;
  if (!sender.tab || sender.tab.id === undefined) return;
  setBadgeForTab(sender.tab.id, msg.channel, msg.speed);
});

// Clear the badge if a tab navigates away from youtube.com entirely.
// Requires the "tabs" permission (see manifest changes, §6 of the spec).
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !/^https?:\/\/([^/]*\.)?youtube\.com/.test(changeInfo.url)) {
    chrome.action.setBadgeText({ text: '', tabId });
  }
});
```

Notes on this reference:

- `chrome.action.setBadgeTextColor` is a newer API — guard it with the
  optional-chaining call shown, or feature-detect, so this doesn't throw
  on older Chrome versions. If it's unavailable, the extension still
  works, just with Chrome's default badge text color.
- The color-coding (custom vs. default) is a nice-to-have, not in the
  hard acceptance criteria — implement it, but if you need to cut scope,
  cutting the color distinction (always using one color) is an acceptable
  reduction; cutting the badge text itself is not.
- Every `chrome.action.*` call above is awaited but the outer message
  listener does not return `true` / keep the channel open — that's
  correct here because we never call `sendResponse` (this message is
  intentionally fire-and-forget per §5).

---

## 8. `content.js` changes — exact integration point

Do **not** rewrite `applySpeed()`'s detection logic. Add one helper and
one call site inside the existing function.

```js
function sendBadgeState(channel, speed) {
  // Fire-and-forget. If the background worker isn't ready yet or the
  // message fails for any reason, that's not fatal — badge just won't
  // update for that one tick, and the next applySpeed() call will retry.
  try {
    chrome.runtime.sendMessage({ type: 'SPEED_STATE', channel, speed });
  } catch (e) {
    // Extension context can be invalidated during a reload while dev
    // testing — swallow, don't throw and break playback logic.
  }
}
```

Inside `applySpeed()`, after computing `channel` and `speed` (or
determining there's no video), call it:

```js
async function applySpeed() {
  const video = getVideo();
  if (!video) {
    sendBadgeState(null, null);   // no video on this page → clear badge
    return;
  }
  const channel = getChannelName();
  const speed = await getSpeedForChannel(channel);
  if (Math.abs(video.playbackRate - speed) > 0.001) {
    applying = true;
    video.playbackRate = speed;
    setTimeout(() => { applying = false; }, 0);
  }
  sendBadgeState(channel, speed);   // always report state, even if rate didn't change
}
```

The key detail: **`sendBadgeState` is called unconditionally whenever a
video exists**, not only when the rate actually changes. The badge needs
to reflect current state even on the many `applySpeed()` calls that are
no-ops for playback (e.g. periodic re-checks, navigation events firing
when the speed was already correct).

---

## 9. Edge cases and required handling

| Case | Required behavior | How it's satisfied |
|---|---|---|
| No video on page (homepage, search results) | Badge clears | `applySpeed()` calls `sendBadgeState(null, null)` when `getVideo()` returns null |
| Channel briefly undetectable but video exists (DOM race, ad transition) | Badge keeps showing last known speed, does not flash empty | `getSpeedForChannel(null)` still returns a real number (falls back to `defaultSpeed`), so `speed` is never `null` here — only `channel` is; badge is only cleared when `speed === null` |
| Tab navigates within YouTube to a different channel | Badge updates to new channel's speed | SPA nav events / observer already trigger `applySpeed()`, which now also calls `sendBadgeState` |
| Tab navigates away from youtube.com entirely | Badge clears | `background.js`'s `chrome.tabs.onUpdated` listener (requires `"tabs"` permission) |
| Multiple YouTube tabs open simultaneously | Each tab's badge is independent | `chrome.action.setBadgeText({ tabId })` is inherently per-tab; `sender.tab.id` naturally scopes every message to the correct tab — no extra bookkeeping needed |
| User closes a tab | No error, no orphaned state | Chrome garbage-collects per-tab badge state automatically; no listener needed for this |
| Extension reloaded (dev mode) while tabs are already open on YouTube | Badge may not reappear until the page is refreshed or the SPA navigates | **Accepted limitation** — content scripts already running before a reload don't get automatically reinjected, so they won't send a fresh `SPEED_STATE` message until something re-triggers `applySpeed()`. Do not try to solve this with `chrome.tabs.query` + re-injection; out of scope for this feature. |
| Browser fully restarted | Badge is naturally absent until each YouTube tab's content script runs `applySpeed()` on load | No special handling needed — this is the expected/correct behavior, not a bug |

---

## 10. Manual test script

Run this after implementing, in order:

1. `python3 -c "import json; json.load(open('manifest.json'))"` — must
   print no error.
2. `node --check background.js && node --check content.js` — must print
   no error.
3. Load/reload the extension at `chrome://extensions`.
4. On the extension's card, click "service worker" (or "Inspect views")
   to open the background worker's console. Leave it open.
5. Open a YouTube video from a channel you have **not** set a custom
   speed for. Confirm: badge shows the default speed (e.g. `1`), badge
   color is the "default" color if you implemented color-coding.
6. Open the popup, set a custom speed (e.g. `1.5`) for that channel, save.
   Confirm: badge updates to `1.5` without needing to reload the tab.
7. Open a second YouTube tab, a different channel, set a different custom
   speed (e.g. `2`). Confirm: switching between the two tabs shows each
   tab's own correct badge — they don't leak into each other.
8. Navigate (within the SPA, i.e. click a suggested video, don't hard
   reload) from one channel to another inside a single tab. Confirm the
   badge updates to the new channel's speed without a manual popup
   interaction.
9. Navigate to `youtube.com` homepage (no video). Confirm badge clears.
10. Navigate that same tab to a non-YouTube site (e.g. `example.com`).
    Confirm badge clears.
11. Check the background service worker console (from step 4) — confirm
    no errors were logged through the whole test.
12. Check the YouTube page's own DevTools console — confirm no errors
    from `content.js`.
13. Re-verify the popup and manage page still work exactly as before
    (unrelated regression check).

If any step fails, fix before marking this feature complete — do not
partially ship (e.g. don't ship "badge works but never clears").

---

## 11. When done

1. Update `AGENTS.md`:
   - Repository layout table: add `background.js`.
   - Architecture diagram: add the background worker and its message flow.
   - Message contract table (§5): add the `SPEED_STATE` row.
   - Permissions section (§10): note `"tabs"` is now used, and why.
   - Do **not** touch the Known Issues list (§8 of `AGENTS.md`) unless
     this feature happened to fix one of those items as a side effect —
     it shouldn't have; if it did, that's worth flagging explicitly
     rather than silently editing the list.
2. Rename or delete this file so the next feature request doesn't collide
   with a stale "active" spec (see `AGENTS.md` §12).
