const byId = id => document.getElementById(id);
const reasons = {
  CUSTOMER_NOT_REACHABLE: 'Unreachable', ADDRESS_ISSUE: 'Address issue', FUTURE_DELIVERY_REQUESTED: 'Delivery requested later',
  CUSTOMER_REFUSED: 'Refused', COD_NOT_READY: 'Cash unavailable'
};
const states = { active: 'Active', human: 'Needs ops', resolved: 'Resolved', closed: 'Closed', opted_out: 'Opted out' };
const languages = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', hour12: true, timeZone: 'Asia/Kolkata' });
const fieldIds = ['search', 'status', 'reason', 'language'];
let selection = '';
let page = 1;
let queueVersion = 0;
let detailsVersion = 0;
let filterTimer;
let refreshTimer;
let nextQueueAt = 0;
let nextMetricsAt = 0;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
async function api(path, data) {
  const opts = data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
  const response = await fetch('/api/ops/' + path, opts);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
for (const [code, label] of Object.entries(reasons)) {
  const option = el('option', label);
  option.value = code;
  byId('reason').append(option);
}
function metrics(data) {
  const count = Number(data.contacted || 0);
  const rescued = Number(data.rescued || 0);
  const elapsed = data.median_ms == null ? '—' : Math.round(data.median_ms / 60000) + ' min';
  const labels = [
    ['Contacted', count, data.contacted_in_30m + ' within 30 min of failed attempt'],
    ['Resolved', data.resolved, 'TMS accepted the outcome'],
    ['Rescued', count ? (100 * rescued / count).toFixed(1) + '%' : '—', rescued + ' delivered · ' + data.recovery_actions + ' accepted recovery actions'],
    ['Median time to resolve', elapsed, 'From failed attempt to TMS confirmation']
  ];
  byId('metrics').replaceChildren(...labels.map(([label, value, description]) => {
    const card = el('article', null, 'metric');
    card.append(el('h2', label), el('strong', value), el('p', description));
    return card;
  }));
}
async function queue() {
  const version = ++queueVersion;
  const params = new URLSearchParams({
    q: byId('search').value, status: byId('status').value, reason: byId('reason').value,
    language: byId('language').value, page: String(page)
  });
  const { cases } = await api('cases?' + params);
  if (version !== queueVersion) return;
  const filtered = page > 1 || fieldIds.some(id => byId(id).value !== '');
  nextQueueAt = Date.now() + (filtered ? 120_000 : 30_000);
  byId('queue-caption').textContent = cases.length ? cases.length + ' on this page' : '';
  byId('page').textContent = 'Page ' + page;
  byId('prev').disabled = page === 1;
  byId('next').disabled = cases.length < 50;
  byId('cases').replaceChildren(...(cases.length ? cases.map(row => {
    const item = el('button', null, 'case-row');
    item.type = 'button';
    item.dataset.current = String(row.id === selection);
    item.setAttribute('aria-pressed', String(row.id === selection));
    const left = el('span');
    left.append(el('strong', row.awb), el('small', row.brand + ' · ' + (reasons[row.reason] || row.reason)));
    item.append(left, el('span', states[row.status] || row.status, 'badge ' + row.status));
    item.onclick = () => {
      selection = row.id;
      byId('action-result').textContent = '';
      for (const button of byId('cases').querySelectorAll('button')) {
        const current = button === item;
        button.dataset.current = String(current); button.setAttribute('aria-pressed', String(current));
      }
      void detail().catch(report);
    };
    return item;
  }) : [el('p', 'No cases match these filters.', 'empty')]));
}
async function detail() {
  if (!selection) return;
  const version = ++detailsVersion;
  const data = await api('cases/' + selection);
  if (version !== detailsVersion) return;
  const row = data.case;
  byId('details-empty').hidden = true;
  byId('detail-body').hidden = false;
  byId('awb').textContent = row.awb;
  byId('meta').textContent = [row.brand, reasons[row.reason], languages[row.language]].filter(Boolean).join(' · ');
  byId('detail-status').textContent = states[row.status] || row.status;
  byId('detail-status').className = 'badge ' + row.status;
  byId('customer-link').href = '/chat/' + row.id;
  byId('takeover').hidden = row.status !== 'active';
  byId('ops-reply').hidden = row.status !== 'human';
  byId('messages').replaceChildren(...data.messages.map(msg => {
    const bubble = el('article', null, 'bubble ' + msg.role);
    bubble.append(el('small', ({ agent: 'Agent', customer: 'Customer', operator: 'Operations' })[msg.role] + ' · ' + time.format(msg.at)), el('p', msg.text));
    return bubble;
  }));
  byId('timeline').replaceChildren(...data.timeline.map(event => {
    const item = el('li'), label = event.event.replaceAll('_', ' ');
    item.append(el('strong', label.charAt(0).toUpperCase() + label.slice(1)), el('small', time.format(event.at) + (event.detail ? ' · ' + event.detail : '')));
    return item;
  }));
}
function report(error) { byId('refresh').textContent = error.message || 'Could not refresh'; }
async function refresh() {
  try {
    if (document.hidden) return;
    const now = Date.now();
    const requests = [];
    if (now >= nextMetricsAt) {
      requests.push(api('metrics').then(data => {
        metrics(data);
        nextMetricsAt = Date.now() + 5 * 60_000;
      }));
    }
    if (now >= nextQueueAt) requests.push(queue());
    if (selection) requests.push(detail());
    if (requests.length) {
      await Promise.all(requests);
      byId('refresh').textContent = 'Updated ' + time.format(Date.now()) + ' IST';
    }
  } catch (error) { report(error); }
  finally { refreshTimer = setTimeout(refresh, 15_000); }
}
function filter() { page = 1; clearTimeout(filterTimer); filterTimer = setTimeout(() => void queue().catch(report), 160); }
for (const id of fieldIds) byId(id).addEventListener(id === 'search' ? 'input' : 'change', filter);
document.querySelector('.filters').onsubmit = event => { event.preventDefault(); filter(); };
byId('prev').onclick = () => { if (page > 1) page--; void queue().catch(report); };
byId('next').onclick = () => { page++; void queue().catch(report); };
byId('takeover').onclick = async () => {
  const id = selection;
  const button = byId('takeover');
  button.disabled = true;
  try { await api('cases/' + id + '/takeover', {}); await Promise.all([detail(), queue()]); }
  catch (error) { byId('action-result').textContent = error.message; }
  finally { button.disabled = false; }
};
byId('ops-reply').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const text = form.elements.text;
  const button = form.querySelector('button');
  button.disabled = true;
  try { await api('cases/' + selection + '/messages', { text: text.value }); text.value = ''; byId('action-result').textContent = ''; await detail(); }
  catch (error) { byId('action-result').textContent = error.message; }
  finally { button.disabled = false; }
};
window.addEventListener('pagehide', () => clearTimeout(refreshTimer));
void refresh();

void api('sandbox-test').then(result => { byId('sandbox-test').hidden = !result.enabled; }).catch(() => {});
byId('sandbox-create').onclick = async () => {
  const button = byId('sandbox-create');
  button.disabled = true;
  try {
    const result = await api('sandbox-test', {});
    byId('sandbox-status').textContent = 'Sandbox created ' + result.awb + '. Waiting for automatic outreach.';
    byId('search').value = result.awb;
    filter();
  } catch (error) {
    byId('sandbox-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};
