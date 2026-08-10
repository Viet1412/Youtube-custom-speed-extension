const VALID_SPEED_STEPS_POPUP = [0.25, 0.5, 1];

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function getState(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'GET_STATE' }, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(response);
    });
  });
}

async function renderSavedCount() {
  const data = await chrome.storage.local.get(['channelSpeeds']);
  const cs = data.channelSpeeds || {};
  const count = Object.keys(cs).length;
  document.getElementById('savedCount').textContent =
    count === 0 ? 'No channel-specific speeds saved yet' : `${count} channel${count === 1 ? '' : 's'} saved`;
}

function openManagePage() {
  chrome.tabs.create({ url: chrome.runtime.getURL('manage.html') });
}

async function init() {
  const statusEl = document.getElementById('status');
  const controlsEl = document.getElementById('controls');
  const tab = await getActiveTab();

  if (!tab || !tab.url || !/youtube\.com/.test(tab.url)) {
    statusEl.style.color = 'red';
    statusEl.textContent = 'Open a YouTube videooo to use this extension.';
    controlsEl.style.display = 'none';
    return;
  }

  const response = await getState(tab.id);
  if (!response) {
    statusEl.textContent = 'Reload the YouTube tab, then reopen this popup.';
    controlsEl.style.display = 'none';
    return;
  }

  const channel = response.channel;
  if (channel) {document.getElementById('channelName').style.color = 'rgb(84, 100, 248)'} ;
  document.getElementById('channelName').textContent = channel || '(not detected on this page)';

  const data = await chrome.storage.local.get(['channelSpeeds', 'defaultSpeed']);
  const channelSpeeds = data.channelSpeeds || {};
  const defaultSpeed = typeof data.defaultSpeed === 'number' ? data.defaultSpeed : 1;
  const hasCustom = channel && Object.prototype.hasOwnProperty.call(channelSpeeds, channel);
  const currentSetting = hasCustom ? channelSpeeds[channel] : defaultSpeed;

  const select = document.getElementById('speedSelect');
  select.value = String(currentSetting);

  document.getElementById('customStatus').textContent = hasCustom
    ? `Custom speed for this channel: ${channelSpeeds[channel]}x`
    : `Using default speed (${defaultSpeed}x) - no custom speed for this channel`;

  document.getElementById('saveChannel').onclick = async () => {
    if (!channel) {
      alert('No channel detected on this page. Open a video page and try again.');
      return;
    }
    const speed = parseFloat(select.value);
    const store = await chrome.storage.local.get(['channelSpeeds']);
    const updated = store.channelSpeeds || {};
    updated[channel] = speed;
    await chrome.storage.local.set({ channelSpeeds: updated });
    chrome.tabs.sendMessage(tab.id, { type: 'APPLY_SPEED' });
    window.close();
  };

  document.getElementById('removeChannel').onclick = async () => {
    if (!channel) return;
    const store = await chrome.storage.local.get(['channelSpeeds']);
    const updated = store.channelSpeeds || {};
    delete updated[channel];
    await chrome.storage.local.set({ channelSpeeds: updated });
    chrome.tabs.sendMessage(tab.id, { type: 'APPLY_SPEED' });
    window.close();
  };

  document.getElementById('saveDefault').onclick = async () => {
    const speed = parseFloat(select.value);
    await chrome.storage.local.set({ defaultSpeed: speed });
    chrome.tabs.sendMessage(tab.id, { type: 'APPLY_SPEED' });
    window.close();
  };

  document.getElementById('manageBtn').onclick = openManagePage;

  const stepData = await chrome.storage.local.get(['speedStep']);
  const currentStep = VALID_SPEED_STEPS_POPUP.includes(stepData.speedStep) ? stepData.speedStep : 0.25;
  document.getElementById('stepSelect').value = String(currentStep);

  document.getElementById('stepSelect').addEventListener('change', async (e) => {
    const step = parseFloat(e.target.value);
    await chrome.storage.local.set({ speedStep: step });
  });

  renderSavedCount();
}

init();
