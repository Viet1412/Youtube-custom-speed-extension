# YouTube Custom Speed Extension

A Chrome extension (Manifest V3) that automatically sets YouTube video playback speed based on the channel of the video being watched, and remembers that speed permanently across browser restarts.

## Overview

This extension provides per-channel YouTube playback speed control. When you watch videos from the same channel, they automatically play at the same speed you last saved for that channel. Channels without saved speeds use a global default speed (configurable, defaults to 1x).

**Stack:** Vanilla JavaScript, HTML, CSS. No framework, no bundler, no TypeScript, no npm dependencies. Every file runs directly in the browser.

## Features

- **Per-channel speed persistence**: Save custom speeds for individual YouTube channels
- **Global default speed**: Set a fallback speed for channels without saved speeds
- **Keyboard shortcuts**: Control speed with `Ctrl+↑` / `Ctrl+↓` (Ctrl+Arrow keys), clear a channel's custom speed with `Ctrl+0`
- **Step size control**: Configure keyboard adjustment step size (0.25x, 0.5x, or 1x)
- **Visual feedback**: Toolbar badge shows current speed and indicates custom vs default
- **Management interface**: Full-page UI to view, search, and manage all saved channel speeds

## Installation

1. Clone this repository
2. Open Chrome and go to `chrome://extensions`
3. Enable "Developer mode" (top-right toggle)
4. Click "Load unpacked" and select this directory
5. The extension will be active immediately

## Usage

### Basic Usage

1. Open any YouTube video
2. Click the extension icon in the toolbar to open the popup
3. Select a speed from the dropdown
4. Click "Save for this channel" to store that speed for the current channel
5. Future videos from the same channel will automatically play at that speed

### Keyboard Shortcuts

- `Ctrl+↑` (or `Ctrl+↓`): Increase or decrease current video playback speed by the step size
- `Ctrl+0`: Clear the custom speed saved for the current channel, in the current tab (falls back to the global default speed)
- Works on any YouTube video page while the extension is active

**Note:** On macOS, `Ctrl+↑`/`Ctrl+↓` may be intercepted by the OS for Mission Control/Exposé unless you customize your system keybindings.

**Note:** `Ctrl+0` is also Chrome's built-in "reset zoom to 100%" shortcut. The extension calls `preventDefault()`/`stopPropagation()` on a video page to suppress it, the same technique used for `Ctrl+↑`/`Ctrl+↓`. Verify this manually after installing — see `AGENTS.md` §9.1.

### Managing Saved Speeds

1. Open the popup and click "Manage saved channels"
2. Or navigate directly to the extension's management page
3. View all saved channel speeds in a searchable table
4. Remove individual channels or clear all saved speeds

## Architecture

The extension uses three independent execution contexts:

1. **Content Script (`content.js`)**: Runs on every YouTube page, detects channel and video elements, applies saved speeds, handles keyboard shortcuts
2. **Background Service Worker (`background.js`)**: Manages toolbar badge display and monitors tab navigation
3. **Extension Pages (`popup.html`, `manage.html`)**: User interfaces for configuration and management

All state is persisted in `chrome.storage.local` with a flat schema:

```json
{
  "channelSpeeds": {
    "Channel Name": 1.5,
    "Another Channel": 2
  },
  "defaultSpeed": 1,
  "speedStep": 0.25
}
```

## File Structure

```
.
├── manifest.json              Extension manifest (MV3)
├── content.js                  Core logic: channel detection, speed application
├── background.js               Service worker: badge management
├── popup.html                  Popup UI (280px wide)
├── popup.js                    Popup logic
├── manage.html                 Full-page management UI
├── manage.js                   Management logic
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── AGENTS.md                   Agent implementation guide
└── features-done/               (directory for completed feature specs)
```

## Development & Testing

### Validation Checklist

Before committing changes, run these checks:

1. **Manifest validation**: `python3 -c "import json; json.load(open('manifest.json'))"`
2. **Syntax validation**: `node --check <file>.js` for each modified JavaScript file
3. **Extension reload**: Reload the unpacked extension via `chrome://extensions`
4. **Functional testing**: 
   - Open a fresh YouTube video page
   - Check DevTools console for errors
   - Test core functionality manually
   - If background.js is touched, also check its console via "Inspect views: service worker"

### Key Developer Notes

- **Code style**: Plain JavaScript, ES2020+, no transpilation
- **Vanilla JavaScript**: Modern ES2020+ syntax only
- **Minimal dependencies**: No npm packages or build steps
- **Direct DOM manipulation**: Extension ships byte-for-byte to users

## Known Limitations

1. **YouTube player API integration**: The extension currently mutates `video.playbackRate` directly instead of using YouTube's internal `setPlaybackRate()` API. This causes YouTube's UI to still show "Normal" speed in the settings menu.

2. **Manual speed changes**: If you manually change speed via YouTube's controls, the extension will silently revert it back to the stored value. There's no way to distinguish between "YouTube auto-reseted" and "user manually changed".

3. **Mutation observer scope**: The observer watches the entire documentElement, which may have non-zero CPU impact on mutation-heavy pages.

4. **No storage cache**: Every speed application re-reads from storage, which adds up under frequent changes.

5. **Channel identity**: Uses display name strings from the DOM, so channel renaming loses saved speeds.

## Contributing

This repository follows specific conventions:

- **Code style**: Plain JavaScript, ES2020+, no transpilation
- **No inline event handlers**: All DOM event listeners use `addEventListener`
- **Flat storage schema**: New persisted state gets its own top-level key
- **Manifest version bumps**: Patch for bugfixes, minor for new features
- **Documentation**: `AGENTS.md` is the authoritative source for implementation details

## License

This is a personal project. See individual files for specific licensing information.

## Support

For issues or feature requests, please refer to the extension's repository or contact the author through the Chrome Web Store listing.
