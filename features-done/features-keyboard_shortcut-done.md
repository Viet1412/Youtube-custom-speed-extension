# Feature spec: Keyboard Shortcut Speed Step (Ctrl+↑ / Ctrl+↓)

**Status:** not yet implemented. This is the active feature spec.
**Read `AGENTS.md` first**, including the updated sections from the speed
badge feature (background service worker, `SPEED_STATE` message, and the
per-tab badge logic) — this spec builds directly on top of that, not on
the original pre-badge architecture. If any function name referenced
below (`applySpeed`, `getVideo`, `getChannelName`, `getSpeedForChannel`,
`sendBadgeState`) doesn't match what's actually in `content.js` because
the badge feature was implemented with different naming, adapt the
references — the **behavior** described here is what's required, not the
literal identifier.

---

## 1. User story

> As a user watching a YouTube video, I want to press Ctrl+↑ to bump the
> playback speed up and Ctrl+↓ to bump it down, by a step size I've
> configured in the popup (0.25, 0.5, or 1), without opening the popup
> each time — and I want that adjustment to stick the same way any other
> speed change in this extension does (persisted per channel).

## 2. Acceptance criteria (all must be true when done)

- [ ] While a YouTube tab has keyboard focus and a video is loaded,
      pressing **Ctrl+ArrowUp** increases the current effective speed by
      the configured step; **Ctrl+ArrowDown** decreases it.
- [ ] The step size is one of exactly three fixed values — `0.25`, `0.5`,
      `1` — selectable in the popup. Default is `0.25` if never set.
- [ ] The adjusted speed is **clamped** to the range from UI — the shortcut
      can never push speed outside what the UI itself allows.
- [ ] The adjusted speed **persists as that channel's saved speed**,
      exactly like using "Save for this channel" in the popup would —
      not a temporary, session-only change. If the channel had no custom
      speed before (was riding on `defaultSpeed`), using the shortcut
      creates a custom entry for it starting from whatever speed was
      currently in effect.
- [ ] The toolbar badge (from the already-shipped badge feature) updates
      to reflect the new speed without any extra plumbing beyond what
      already exists — see §7 for why this should be automatic.
- [ ] The shortcut does **not** fire while keyboard focus is inside a
      text input, textarea, or any `contenteditable` element (e.g.
      YouTube's search box, comment box) — typing must never be hijacked.
- [ ] The shortcut does **not** fire on YouTube pages with no video
      loaded (homepage, search results) — silent no-op.
- [ ] Holding the key combo down (OS key-repeat) does **not** spam
      dozens of storage writes per second — only the initial press per
      "hold" registers.
- [ ] If the speed is already at the clamp boundary (`0.25` or `5` depend on UI)
      and the corresponding direction is pressed again, nothing is written to
      storage and no channel gets needlessly "promoted" from default to
      custom for a no-op change.
- [ ] No new manifest permissions are required or added for this feature.
- [ ] Existing features (badge, popup controls, manage page) continue to
      work unchanged.

## 3. Design decisions (read before implementing)

**Why a `document` keydown listener in `content.js`, not `chrome.commands`.**
Chrome's `commands` API (a `manifest.json` `"commands"` block, handled via
`chrome.commands.onCommand` in the background worker) is the "correct"
way to register a truly global keyboard shortcut. It was considered and
rejected for this feature:

- It's scoped to the whole browser, not "when a YouTube tab has focus,"
  so extra plumbing would be needed to route the command back to the
  right tab anyway.
- Chrome limits extensions to 4 commands total and shortcuts are user
  remappable/collidable in `chrome://extensions/shortcuts`, adding a
  layer of indirection this feature doesn't need.
- A plain `keydown` listener in `content.js`, scoped to the YouTube page
  itself, is simpler, matches how YouTube's own native hotkeys work
  (e.g. Shift+`.`/Shift+`,` for 0.25x speed steps), and requires zero
  manifest changes.

Use the `keydown` listener approach. Do not add a `"commands"` block to
`manifest.json` for this feature.

**Why the persisted result becomes the channel's custom speed, not a
temporary override.** This extension's entire premise is "speed
preference persists per channel." A keyboard shortcut that nudges speed
but forgets it on the next video would be inconsistent with every other
control in the UI and would surprise users who expect the same durability
they get from the popup. Persist it the same way.

**Known, accepted platform limitation — read this before testing "why
doesn't it work":** On **macOS**, `Ctrl+↑` and `Ctrl+↓` are bound at the
**operating system** level to Mission Control / App Exposé by default.
The OS intercepts these key combinations before they ever reach Chrome,
so no amount of `preventDefault()`/`stopPropagation()` in this extension
can make them fire on a Mac with default OS keybindings. This is not a
bug in this feature and it is **out of scope** to work around (e.g., by
picking OS-safe alternate keys, or building a remapping UI) unless a
separate future feature spec explicitly asks for that. Document this in
your PR description so it isn't reported as a regression. On Windows and
Linux, this conflict does not exist by default.

---

## 4. File changes checklist

| File | Change |
|---|---|
| `manifest.json` | Bump `"version"` only (patch, e.g. `0.8.0` → `0.9.0` — check current value first). **No permission or manifest-structure changes.** |
| `content.js` | Add a `keydown` listener, a target/editable-element guard, and an `adjustSpeedByStep()` function. Add two module-level constants (`MIN_SPEED`, `MAX_SPEED`). |
| `popup.html` | Add a new labeled `<select>` for step size (three fixed options: `0.25`, `0.5`, `1`). Reuses existing `label`/`select` CSS rules already defined in the `:root`-token stylesheet — no new CSS tokens required. |
| `popup.js` | On load, read `speedStep` from storage and set the new select's value (default `0.25` if unset). Add a `change` listener that persists the new value immediately. |
| `background.js`, `manage.html`, `manage.js`, icons | **No changes.** This feature is entirely local to `content.js` (behavior) and `popup.html`/`popup.js` (the one setting control). |

---

## 5. Data model addition

One new top-level key in `chrome.storage.local`, per `AGENTS.md` §4's
"add new persisted state as a new top-level key" convention:

```jsonc
{
  // ...existing keys unchanged (channelSpeeds, defaultSpeed)...
  "speedStep": 0.25   // number, must be one of: 0.25, 0.5, 1. Defaults to 0.25 if absent.
}
```

No new message type is needed for this feature. `content.js` already has
direct `chrome.storage.local` access (content scripts can call the
`storage` API directly — this is unlike `chrome.action`, which required
the background worker relay in the badge feature). Update `AGENTS.md`'s
data model section (§4) to include this key when you're done — see §9.

---

## 6. `content.js` — reference implementation

Add these near the top of the file, alongside the existing selector list
and constants:

```js
// Keep these numerically identical to the min/max <option> values in
// popup.html's #speedSelect — there is no shared constants file, so if
// that dropdown's range ever changes, update these two lines too.
const MIN_SPEED = 0.25;
const MAX_SPEED = 5;

const VALID_SPEED_STEPS = [0.25, 0.5, 1];
```

Add these functions (placed near `applySpeed()`, since they share its
helpers):

```js
function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

async function adjustSpeedByStep(direction) {
  const video = getVideo();
  if (!video) return; // nothing to adjust

  const channel = getChannelName();
  if (!channel) return; // can't persist without knowing which channel — silent no-op, don't touch defaultSpeed as a fallback

  const data = await chrome.storage.local.get(['channelSpeeds', 'defaultSpeed', 'speedStep']);
  const channelSpeeds = data.channelSpeeds || {};
  const defaultSpeed = typeof data.defaultSpeed === 'number' ? data.defaultSpeed : 1;
  const step = VALID_SPEED_STEPS.includes(data.speedStep) ? data.speedStep : 0.25;

  const currentSpeed = Object.prototype.hasOwnProperty.call(channelSpeeds, channel)
    ? channelSpeeds[channel]
    : defaultSpeed;

  let newSpeed = direction === 'up' ? currentSpeed + step : currentSpeed - step;
  newSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, newSpeed));
  newSpeed = Math.round(newSpeed * 100) / 100; // avoid float drift, e.g. 0.1 + 0.2 artifacts

  if (newSpeed === currentSpeed) return; // already at the boundary — don't write, don't promote this channel to a custom entry for a no-op

  channelSpeeds[channel] = newSpeed;
  await chrome.storage.local.set({ channelSpeeds });

  // Apply immediately for a snappy keyboard-shortcut feel rather than
  // waiting on the round trip through the existing storage.onChanged
  // listener. That listener will also fire and call applySpeed() again —
  // harmless, since applySpeed() already no-ops when the rate is already
  // correct, and re-sending badge state is cheap.
  await applySpeed();
}

function handleSpeedShortcutKeydown(event) {
  const isPlainCtrlArrow =
    event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
    (event.key === 'ArrowUp' || event.key === 'ArrowDown');
  if (!isPlainCtrlArrow) return;
  if (event.repeat) return; // ignore OS key-repeat auto-fire from a held key
  if (isEditableTarget(event.target)) return; // never hijack typing

  const video = getVideo();
  if (!video) return; // no video on this page, let the key do whatever it normally does

  event.preventDefault();
  event.stopPropagation();
  adjustSpeedByStep(event.key === 'ArrowUp' ? 'up' : 'down');
}

document.addEventListener('keydown', handleSpeedShortcutKeydown, true);
```

Notes:

- The listener is registered with `capture: true` (the `true` third
  argument) so it observes the event before YouTube's own page scripts
  get a chance to react to it, minimizing any chance of interference.
- `adjustSpeedByStep` reuses `getVideo()`, `getChannelName()`, and
  `applySpeed()` — do not duplicate their logic. If the badge feature's
  implementation renamed any of these, use those names instead; the
  behavior contract (detect video → detect channel → resolve effective
  speed → clamp → persist → reapply) is what must hold.
- This function intentionally does **not** call `sendBadgeState()`
  directly — `applySpeed()` already does that as part of its normal
  flow (per the badge feature spec), so calling it again here would be
  duplicate, not incorrect, but unnecessary. Don't add a redundant call.

---

## 7. Why the badge updates "for free"

You should not need to touch `background.js` or add any new messaging
for the badge to reflect keyboard-adjusted speed. The chain is already
wired end to end from the badge feature:

```
adjustSpeedByStep() writes chrome.storage.local
        │
        ▼
applySpeed() is called directly (immediate) AND fires via the existing
storage.onChanged listener (redundant, harmless)
        │
        ▼
applySpeed() calls sendBadgeState(channel, speed)  ← already exists
        │
        ▼
background.js relays it to chrome.action.setBadgeText  ← already exists
```

If you find yourself writing new code to update the badge for this
feature, stop — that's a sign the badge feature's `applySpeed()`
integration isn't being reused correctly. Fix the reuse, don't duplicate
the badge-update path.

---

## 8. `popup.html` / `popup.js` — step size control

Add to `popup.html`, in the existing `<div id="controls">` block — a
reasonable placement is right after the existing speed `<select>`/save
buttons, before the `<hr>` that precedes the "Manage saved channels" row:

```html
<hr>
<div>
  <label for="stepSelect">Keyboard shortcut step (Ctrl+↑ / Ctrl+↓)</label>
  <select id="stepSelect">
    <option value="0.25">0.25x per press</option>
    <option value="0.5">0.5x per press</option>
    <option value="1">1x per press</option>
  </select>
</div>
```

This reuses the existing `label` and `select` CSS rules already defined
in `popup.html`'s `:root`-token stylesheet (`AGENTS.md` §9 convention) —
no new CSS is required.

This control **auto-saves on change** (no separate "Save" button), unlike
the per-channel/default speed controls. That's a deliberate, different
pattern from the rest of the popup: those controls represent an action
scoped to "this channel" or "all channels" with real ambiguity about
intent, worth an explicit button. This is a single global setting with
exactly three fixed choices — auto-save on change is simpler and there's
no ambiguity to resolve with a confirm step.

Add to `popup.js`, inside `init()` (or equivalent), after the tab/state
checks already there:

```js
const stepData = await chrome.storage.local.get(['speedStep']);
const currentStep = VALID_SPEED_STEPS_POPUP.includes(stepData.speedStep) ? stepData.speedStep : 0.25;
document.getElementById('stepSelect').value = String(currentStep);

document.getElementById('stepSelect').addEventListener('change', async (e) => {
  const step = parseFloat(e.target.value);
  await chrome.storage.local.set({ speedStep: step });
});
```

Define `VALID_SPEED_STEPS_POPUP = [0.25, 0.5, 1]` at the top of
`popup.js` (a separate constant from `content.js`'s `VALID_SPEED_STEPS` —
there is no shared file between the two contexts today, per `AGENTS.md`;
don't introduce one just for this small a duplication).

---

## 9. Edge cases and required handling

| Case | Required behavior | How it's satisfied |
|---|---|---|
| Focus is in a text input/textarea/contenteditable (search box, comment box) | Shortcut does nothing, native typing behavior (e.g. text-cursor word-jump) is preserved | `isEditableTarget()` guard checked before anything else fires |
| No video on the current page | Silent no-op | `getVideo()` returns null → early return |
| Channel briefly undetectable (ad transition, DOM race) but video exists | Silent no-op for that keypress (does not fall back to editing `defaultSpeed`) | `getChannelName()` returns null → early return before any storage write |
| Key held down (OS auto-repeat) | Only the initial press registers; no rapid-fire storage writes | `event.repeat` check |
| Speed already at `MIN_SPEED`/`MAX_SPEED`, same-direction press again | No storage write, no badge flicker, channel not "promoted" to custom if it wasn't already | `newSpeed === currentSpeed` check after clamping, before the write |
| Multiple YouTube tabs open | Shortcut only affects whichever tab currently has keyboard focus | Inherent to DOM `keydown` — each tab's content script only receives events when that tab's document has focus, no extra bookkeeping needed |
| macOS default OS keybindings for Ctrl+↑/↓ | Shortcut will not fire; this is expected | Documented in §3 as an accepted, out-of-scope platform limitation — do not attempt a workaround |
| Popup is open and focused when the shortcut is pressed | Out of scope — the shortcut is only wired to the YouTube tab's own document, not the popup's | No handling needed; note if asked, this is a deliberate non-goal, not an oversight |
| Fullscreen / Picture-in-Picture playback | Should continue to work, since the underlying document and its listeners aren't detached by the Fullscreen API | Verify manually in testing (§10) — flagged here because it's plausible but unverified until tested |

---

## 10. Manual test script

Run after implementing, in order:

1. `python3 -c "import json; json.load(open('manifest.json'))"` — no error.
2. `node --check content.js && node --check popup.js` — no error.
3. Reload the extension at `chrome://extensions`.
4. Open the popup on any YouTube video tab. Confirm the new step-size
   selector shows `0.25x per press` by default, and that changing it
   persists (reopen the popup, confirm the new value stuck).
5. On a channel with **no** saved speed, press Ctrl+↑ once. Confirm:
   video visibly speeds up, the toolbar badge updates, and opening the
   popup now shows this channel has a custom speed saved (not just
   riding the default).
6. Press Ctrl+↓ repeatedly past `0.25` (down to the floor). Confirm speed
   stops at `0.25` and does not go lower or throw errors.
7. Press Ctrl+↑ repeatedly past `3` (up to the ceiling). Confirm speed
   stops at `3`.
8. Change the step size in the popup to `1`, return to the video, press
   Ctrl+↑ once. Confirm the jump is a full `1.0`, not `0.25`.
9. Click into YouTube's search box or a comment box, press Ctrl+↑ /
   Ctrl+↓. Confirm nothing happens to playback speed and normal
   text-field behavior is unaffected.
10. Press and **hold** Ctrl+↑ for ~2 seconds. Confirm the speed does not
    rapidly cycle through many steps — behavior should look like at most
    one or two increments, not dozens.
11. Open the background service worker console (`chrome://extensions` →
    "service worker") and the page's own DevTools console. Repeat steps
    5–10. Confirm no errors in either console.
12. Navigate to the YouTube homepage (no video). Press Ctrl+↑/Ctrl+↓.
    Confirm no errors and nothing happens.
13. Enter fullscreen on a playing video, press Ctrl+↑. Confirm it still
    works (exit fullscreen to visually confirm the speed/badge changed).
14. **If testing on macOS:** confirm Ctrl+↑/Ctrl+↓ do not reach the page
    at all (this is expected — see §3). Do not treat this as a bug to
    fix. If a Windows/Linux machine is available, confirm it works there
    to isolate the platform difference.
15. Re-verify the popup's existing speed controls, the manage page, and
    the toolbar badge all still work exactly as before (regression check).

Do not mark this feature complete if any step fails — including step 14's
expected non-behavior on macOS, which should be *confirmed and
documented*, not silently ignored either way.

---

## 11. When done

1. Update `AGENTS.md`:
   - Data model section (§4): add the `speedStep` key.
   - Repository layout / file descriptions: note that `content.js` now
     also owns keyboard shortcut handling, and that `popup.html`/`popup.js`
     now also control `speedStep`.
   - Conventions section (§9): if useful, add a note about the
     "auto-save on change" pattern now existing alongside the
     "explicit save button" pattern, and when to use which for future
     settings controls.
   - Do **not** add a platform-limitations section to the Known Issues
     list (§8 of `AGENTS.md`) for the macOS Ctrl+Arrow conflict — that
     list is for *this codebase's* tech debt, not OS behavior outside
     its control. Instead, add it as its own small subsection (e.g. "Platform notes") rather than mixing it into the tech-debt list.
2. Rename this file (e.g. `features-keyboard_shortcut-done.md`), so the next feature request gets a clean, single active `features.md`, per `AGENTS.md` §12.
