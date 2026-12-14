(() => {
  'use strict';
  const labelled = (...labels) => labels.map(label => `button[aria-label="${label}" i]`).join(',');
  const selectors = {
    start: 'button[data-dictation-button="idle"],' + labelled('听写', '聽寫', 'Dictate'),
    finish: labelled('停止听写', '停止聽寫', 'Stop dictation'),
    cancel: labelled('取消听写', '取消聽寫', 'Cancel dictation'),
    send: 'button[data-testid="send-button"],' + labelled('发送', '傳送', 'Send', 'Send prompt', '发送提示'),
    generating: 'button[data-testid="stop-button"],' + labelled('停止', 'Stop', 'Stop generating', '停止生成'),
    read: labelled('朗读', '朗讀', 'Read aloud'),
    stopRead: labelled('停止朗读', '停止朗讀', 'Stop reading aloud', 'Stop reading')
  };
  const workForm = 'form[data-composer-placement]';
  const editorSelector = '[data-composer-markdown][contenteditable="true"],#prompt-textarea';
  const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  const find = (root, selector) => [...(root?.querySelectorAll(selector) ?? [])].find(visible);
  const enabled = button => button && !button.disabled && !button.matches('[aria-disabled="true"],[aria-busy="true"]');
  const editor = () => find(document, editorSelector);
  const composer = () => {
    const field = editor();
    return field?.closest('form') || field?.closest('[data-chatgpt-composer]') ||
      find(document, workForm) || find(document, 'form[data-chatgpt-composer]');
  };
  const button = (kind, root = composer()) => find(root, selectors[kind]);
  const draft = () => {
    const field = editor();
    return (field?.value ?? field?.innerText ?? '').replace(/[\u200B\uFEFF]/g, '').trim();
  };
  const userIds = () => new Set([...document.querySelectorAll('[data-accepted-prompt-id],[data-message-author-role="user"][data-message-id]')]
    .map(node => node.getAttribute('data-accepted-prompt-id') || node.getAttribute('data-message-id')));
  const replyRoot = node => node.closest('[data-talvt-turn-state],article,[data-testid^="conversation-turn-"]');
  const replies = () => [...new Set([...document.querySelectorAll(selectors.read + ',' + selectors.stopRead)]
    .filter(visible).map(replyRoot).filter(Boolean))];
  const replyId = node => node.closest('[data-turn-key]')?.getAttribute('data-turn-key') ||
    node.querySelector('[data-message-author-role="assistant"][data-message-id]')?.getAttribute('data-message-id') ||
    node.getAttribute('data-testid') || node;
  const completed = node => {
    const state = node.getAttribute('data-talvt-turn-state');
    return (!state || state === 'complete') && !node.querySelector('[data-is-streaming="true"],.result-streaming');
  };
  globalThis.LittleLampPage = { editor, button, enabled, draft, userIds, replies, replyId, completed, selectors, composer };
})();
