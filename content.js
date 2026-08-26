// content.js
// Runs on every youtube.com page. Detects the channel of the video currently
// playing, applies the saved per-channel speed (or the global default), and
// keeps re-applying it because YouTube is a single-page app that swaps video
// elements and resets playbackRate on navigation, ads, and quality changes.

(function () {
  const MIN_SPEED = 0.25;
  const MAX_SPEED = 5;
  const VALID_SPEED_STEPS = [0.25, 0.5, 1];

  const CHANNEL_SELECTORS = [
    'ytd-video-owner-renderer ytd-channel-name yt-formatted-string a',
    '#upload-info ytd-channel-name a',
    'ytd-channel-name#channel-name a',
    '#channel-name #text a',
    '#top-row ytd-channel-name a'
  ];

  function getChannelName() {
    for (const sel of CHANNEL_SELECTORS) {
      const el = document.querySelector(sel);
      const text = el && el.textContent && el.textContent.trim();
      if (text) return text;
    }
    return null;
  }

  function getVideo() {
    return document.querySelector('video');
  }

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

  async function getSpeedForChannel(channel) {
    const data = await chrome.storage.local.get(['channelSpeeds', 'defaultSpeed']);
    const channelSpeeds = data.channelSpeeds || {};
    const defaultSpeed = typeof data.defaultSpeed === 'number' ? data.defaultSpeed : 1;
    if (channel && Object.prototype.hasOwnProperty.call(channelSpeeds, channel)) {
      return channelSpeeds[channel];
    }
    return defaultSpeed;
  }

  let applying = false;

  async function applySpeed() {
    const video = getVideo();
    if (!video) {
      sendBadgeState(null, null); // no video on this page → clear badge
      return;
    }
    const channel = getChannelName();
    const speed = await getSpeedForChannel(channel);
    if (Math.abs(video.playbackRate - speed) > 0.001) {
      applying = true;
      video.playbackRate = speed;
      // clear the guard on next tick so ratechange event doesn't loop
      setTimeout(() => { applying = false; }, 0);
    }
    sendBadgeState(channel, speed); // always report state, even if rate didn't change
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return false;
  }

  async function adjustSpeedByStep(direction) {
    const video = getVideo();
    if (!video) return;

    const channel = getChannelName();
    if (!channel) return;

    const data = await chrome.storage.local.get(['channelSpeeds', 'defaultSpeed', 'speedStep']);
    const channelSpeeds = data.channelSpeeds || {};
    const defaultSpeed = typeof data.defaultSpeed === 'number' ? data.defaultSpeed : 1;
    const step = VALID_SPEED_STEPS.includes(data.speedStep) ? data.speedStep : 0.25;

    const currentSpeed = Object.prototype.hasOwnProperty.call(channelSpeeds, channel)
      ? channelSpeeds[channel]
      : defaultSpeed;

    let newSpeed = direction === 'up' ? currentSpeed + step : currentSpeed - step;
    newSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, newSpeed));
    newSpeed = Math.round(newSpeed * 100) / 100;

    if (newSpeed === currentSpeed) return;

    channelSpeeds[channel] = newSpeed;
    await chrome.storage.local.set({ channelSpeeds });

    await applySpeed();
  }

  function handleSpeedShortcutKeydown(event) {
    const isPlainCtrlArrow =
      event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown');
    if (!isPlainCtrlArrow) return;
    if (event.repeat) return;
    if (isEditableTarget(event.target)) return;

    const video = getVideo();
    if (!video) return;

    event.preventDefault();
    event.stopPropagation();
    adjustSpeedByStep(event.key === 'ArrowUp' ? 'up' : 'down');
  }

  document.addEventListener('keydown', handleSpeedShortcutKeydown, true);

  function isPlainCtrlZero(event) {
    return event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
      (event.code === 'Digit0' || event.code === 'Numpad0');
  }

  async function clearCustomSpeedForChannel() {
    const channel = getChannelName();
    if (!channel) return;

    const data = await chrome.storage.local.get(['channelSpeeds']);
    const channelSpeeds = data.channelSpeeds || {};
    if (!Object.prototype.hasOwnProperty.call(channelSpeeds, channel)) return; // nothing saved for this channel

    delete channelSpeeds[channel];
    await chrome.storage.local.set({ channelSpeeds });

    await applySpeed(); // re-apply now so the tab immediately reflects the fallback (default) speed
  }

  function handleClearSpeedShortcutKeydown(event) {
    if (!isPlainCtrlZero(event)) return;
    if (event.repeat) return;
    if (isEditableTarget(event.target)) return;

    const video = getVideo();
    if (!video) return;

    // Ctrl+0 is also Chrome's built-in "reset zoom to 100%" shortcut. Suppress
    // it here the same way Ctrl+Arrow suppresses browser scroll — see
    // AGENTS.md §9.1 for the platform caveat if this ever stops fully
    // suppressing the browser zoom action.
    event.preventDefault();
    event.stopPropagation();
    clearCustomSpeedForChannel();
  }

  document.addEventListener('keydown', handleClearSpeedShortcutKeydown, true);

  function attachVideoListeners(video) {
    if (video.dataset.speedExtAttached) return;
    video.dataset.speedExtAttached = 'true';
    // YouTube resets playbackRate to 1 on some ad transitions / source swaps.
    video.addEventListener('ratechange', () => {
      if (applying) return;
      applySpeed();
    });
    video.addEventListener('loadedmetadata', applySpeed);
  }

  // SPA navigation: YouTube fires these custom events on client-side nav.
  document.addEventListener('yt-navigate-finish', () => setTimeout(applySpeed, 400));
  document.addEventListener('yt-page-data-updated', () => setTimeout(applySpeed, 400));

  // Fallback for URL changes / DOM swaps not caught by the events above.
  let lastUrl = location.href;
  const observer = new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      setTimeout(applySpeed, 500);
    }
    const video = getVideo();
    if (video) attachVideoListeners(video);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // Retry loop right after load: channel name / video element can lag behind the initial DOM ready state.
  let attempts = 0;
  const initTimer = setInterval(() => {
    attempts += 1;
    applySpeed();
    const video = getVideo();
    if (video) attachVideoListeners(video);
    if (attempts >= 8) clearInterval(initTimer);
  }, 750);

  // React immediately when the popup changes storage.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.channelSpeeds || changes.defaultSpeed)) {
      applySpeed();
    }
  });

  // Respond to the popup asking for current page state.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'GET_STATE') {
      const video = getVideo();
      sendResponse({
        channel: getChannelName(),
        currentRate: video ? video.playbackRate : null
      });
      return true;
    }
    if (msg && msg.type === 'APPLY_SPEED') {
      applySpeed();
      return false;
    }
  });

  applySpeed();
})();
