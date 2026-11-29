// The chat window, used by both sides.
import { h, icon } from '/common.js';

const when = (at) => {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};
export const newCid = () =>
  [...crypto.getRandomValues(new Uint8Array(16))].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('');

/**
 * send(text, cid) -> the updated chat, or throws an Error with a message to show.
 * item(message) -> {label, tap} for an "I want it" message: its status now, and what tapping it does.
 * read(upTo) is told the newest message seen. Returns {update(chat), refresh(), close(), chatId}.
 */
export function openChat(chat, { title, send, read, item, options, onclose }) {
  const log = h('div.chat-log', { role: 'log', 'aria-live': 'polite' });
  const problem = h('p.sub.chat-problem', { role: 'alert' });
  const box = h('textarea.field', { rows: 1, maxlength: 1000, placeholder: 'Message', 'aria-label': 'Message', enterkeyhint: 'send' });
  const go = h('button.round.send', { 'aria-label': 'Send' }, icon('send'));
  const form = h('form.composer', { onsubmit: submit }, box, go);
  const dlg = h('dialog.chat', { 'aria-label': title },
    h('div.sheet-head', null, h('div.grow', null, h('h2', null, title), chat.list && h('p.sub', null, chat.list)),
      options && h('button.round', { 'aria-label': 'Chat options', onclick: () => options() }, icon('more')),
      h('button.round', { 'aria-label': 'Close', onclick: close }, icon('close'))),
    log, problem, form);

  let current = null;
  let pending = null; // text waiting to be sent, with its id so a retry can't post twice
  let finished = false;

  function update(next) {
    const last = next.messages.at(-1)?.id;
    const changed = !current || current.messages.at(-1)?.id !== last;
    current = next;
    form.hidden = next.closed;
    if (!changed) return;
    draw(next.messages.at(-1)?.mine);
    seen();
  }
  function draw(toEnd) {
    const next = current;
    const nearEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    log.replaceChildren(...(next.messages.length ? next.messages.map((m) =>
      bubble(m)) : [h('p.empty', null, 'No messages.')]));
    if (nearEnd || toEnd) log.scrollTop = log.scrollHeight;
  }
  function bubble(m) {
    const about = m.kind === 'want' ? item?.(m) : null;
    return h(`${about?.tap ? 'button' : 'div'}.bubble${m.mine ? '.mine' : ''}`, { onclick: about?.tap },
      m.kind === 'want' && h('p.want-label', null, 'I want it'),
      h('p.bubble-text', null, m.text),
      about && h('p.bubble-status', null, about.label && h('span.tag', null, about.label), about.tap && h('span', null, 'Tap to mark')),
      h('p.bubble-time', null, when(m.at)));
  }
  function refresh() { if (current) draw(false); }
  function seen() {
    const last = current?.messages.at(-1)?.id;
    if (last && current.unread && !document.hidden && !finished) { current.unread = 0; read(last); }
  }
  async function submit(e) {
    e.preventDefault();
    const text = box.value.trim();
    if (!text || go.disabled) return;
    if (pending?.text !== text) pending = { text, cid: newCid() };
    go.disabled = true;
    problem.textContent = '';
    try {
      const next = await send(pending.text, pending.cid);
      pending = null;
      if (box.value.trim() === text) box.value = '';
      size();
      update(next);
    } catch (err) {
      problem.textContent = err.message || 'Not sent. Try again.';
    }
    go.disabled = false;
    box.focus();
  }
  function size() {
    box.style.height = 'auto';
    box.style.height = Math.min(120, box.scrollHeight + 2) + 'px';
  }
  // Keep the message box above the iPhone keyboard.
  const vv = window.visualViewport;
  function fit() {
    if (!vv) return;
    dlg.style.height = Math.min(vv.height - 12, 900) + 'px';
    dlg.style.marginBottom = Math.max(0, window.innerHeight - vv.height - vv.offsetTop) + 'px';
    log.scrollTop = log.scrollHeight;
  }
  function close() {
    if (finished) return;
    finished = true;
    vv?.removeEventListener('resize', fit);
    document.removeEventListener('visibilitychange', seen);
    const toast = dlg.querySelector('#toast');
    if (toast) document.body.append(toast);
    if (dlg.open) dlg.close();
    dlg.remove();
    onclose?.();
  }
  box.addEventListener('input', size);
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  vv?.addEventListener('resize', fit);
  document.addEventListener('visibilitychange', seen);
  dlg.addEventListener('close', close);
  document.body.append(dlg);
  dlg.showModal();
  box.blur();
  update(chat);
  fit();
  return { update, refresh, close, chatId: chat.id };
}
