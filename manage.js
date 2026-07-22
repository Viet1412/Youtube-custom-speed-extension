let allEntries = []; // [[channel, speed], ...]

async function loadEntries() {
  const data = await chrome.storage.local.get(['channelSpeeds']);
  const cs = data.channelSpeeds || {};
  allEntries = Object.entries(cs).sort((a, b) => a[0].localeCompare(b[0]));

  const hasData = Object.keys(cs).length > 0;
  // Set hidden to true if there's NO data, false if there IS data
  document.getElementById('clearAll').hidden = !hasData;
}

function render(filterText) {
  const tbody = document.getElementById('tableBody');
  const emptyState = document.getElementById('emptyState');
  const countLabel = document.getElementById('countLabel');
  tbody.innerHTML = '';

  const filtered = filterText
    ? allEntries.filter(([channel]) => channel.toLowerCase().includes(filterText.toLowerCase()))
    : allEntries;

  countLabel.textContent = `${allEntries.length} channel${allEntries.length === 1 ? '' : 's'} saved total`;

  if (filtered.length === 0) {
    emptyState.style.display = 'block';
    emptyState.textContent = allEntries.length === 0
      ? 'No saved channel with custom speed yet. Set one from the extension popup on a YouTube video page.'
      : 'No saved channel match your filter.';
    return;
  }
  emptyState.style.display = 'none';

  filtered.forEach(([channel, speed]) => {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    nameTd.textContent = channel;

    const speedTd = document.createElement('td');
    speedTd.className = 'speed';
    speedTd.textContent = `${speed}x`;

    const actionsTd = document.createElement('td');
    actionsTd.className = 'actions';
    const removeBtn = document.createElement('button');
    removeBtn.className = 'remove';
    removeBtn.textContent = 'Remove';
    removeBtn.onclick = async () => {
      const data = await chrome.storage.local.get(['channelSpeeds']);
      const cs = data.channelSpeeds || {};
      delete cs[channel];
      await chrome.storage.local.set({ channelSpeeds: cs });
      await loadEntries();
      render(document.getElementById('searchBox').value.trim());
    };
    actionsTd.appendChild(removeBtn);

    tr.appendChild(nameTd);
    tr.appendChild(speedTd);
    tr.appendChild(actionsTd);
    tbody.appendChild(tr);
  });
}

document.getElementById('searchBox').addEventListener('input', (e) => {
  render(e.target.value.trim());
});

document.getElementById('clearAll').addEventListener('click', async () => {
  if (allEntries.length === 0) return;
  const confirmed = confirm(`Remove all ${allEntries.length} saved channels ? This cannot be undone.`);
  if (!confirmed) return;
  await chrome.storage.local.set({ channelSpeeds: {} });
  await loadEntries();
  render(document.getElementById('searchBox').value.trim());
});

// Keep this page in sync if the popup changes storage while this tab is open.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.channelSpeeds) {
    await loadEntries();
    render(document.getElementById('searchBox').value.trim());
  }
});

(async function init() {
  await loadEntries();
  render('');
})();
