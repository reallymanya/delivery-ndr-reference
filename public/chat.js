const id = location.pathname.split('/').at(-1);
const thread = document.getElementById('chat-messages');
const form = document.getElementById('chat-form');
const state = document.getElementById('chat-state');
const error = document.getElementById('chat-error');
const button = form.querySelector('button');
let seen = '';
let version = 0;
let canReceiveReplies = true;
const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' });
async function chat(path = '', data) {
  const options = data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {};
  const response = await fetch('/api/chat/' + id + path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
async function update() {
  const current = ++version;
  try {
    const data = await chat();
    if (current !== version) return;
    state.textContent = ({
      active: 'Automated delivery assistant', human: 'Awaiting a reply from delivery operations', resolved: 'Request resolved',
      closed: 'Conversation closed', opted_out: 'Messages stopped'
    })[data.status] || '';
    canReceiveReplies = data.status === 'active' || data.status === 'human';
    form.hidden = ['closed', 'opted_out'].includes(data.status);
    if (data.status === 'resolved') form.elements.text.placeholder = 'Send STOP to opt out';
    const snapshot = JSON.stringify(data.messages);
    if (seen === snapshot) return;
    seen = snapshot;
    thread.replaceChildren(...data.messages.map(msg => {
      const bubble = document.createElement('article');
      bubble.className = 'bubble ' + msg.role;
      const label = document.createElement('small');
      label.textContent = (msg.role === 'customer' ? 'You' : 'Dellivery') + ' · ' + time.format(msg.at);
      const text = document.createElement('p');
      text.textContent = msg.text;
      bubble.append(label, text);
      return bubble;
    }));
    thread.scrollTop = thread.scrollHeight;
  } catch (failure) { error.textContent = failure.message || 'Could not load the chat.'; }
}
form.onsubmit = async event => {
  event.preventDefault();
  const input = form.elements.text;
  button.disabled = true;
  error.textContent = '';
  try { await chat('/messages', { text: input.value }); input.value = ''; await update(); }
  catch (failure) { error.textContent = failure.message; }
  finally { button.disabled = false; }
};
setInterval(() => {
  if (!document.hidden && canReceiveReplies) void update();
}, 5000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void update();
});
void update();
