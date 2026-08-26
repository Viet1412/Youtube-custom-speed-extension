// background.js
// MV3 service worker. Relays speed state from content.js into a
// per-tab toolbar badge via chrome.action, which content scripts
// cannot call directly.

const BADGE_COLOR_CUSTOM = '#b300b3';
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