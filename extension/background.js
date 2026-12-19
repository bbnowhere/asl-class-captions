// Service worker. Opens the teacher panel in a normal tab (popups close when
// they lose focus). The Zoom caption sender is added in step 4.

const PANEL_URL = chrome.runtime.getURL("panel.html");

chrome.action.onClicked.addListener(async () => {
  const [existing] = await chrome.runtime.getContexts({
    contextTypes: ["TAB"],
    documentUrls: [PANEL_URL],
  });
  if (existing) {
    await chrome.tabs.update(existing.tabId, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: PANEL_URL });
  }
});
