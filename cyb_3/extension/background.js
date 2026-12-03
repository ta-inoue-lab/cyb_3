// アイコン操作で管理画面を専用タブとして開く（既に開いていればそのタブへ移動）。
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('editor.html');
  // tabs権限なしでも、自拡張のページのURLは参照できる。
  const existing = (await chrome.tabs.query({})).find(tab => tab.url && tab.url.startsWith(url));
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
});
