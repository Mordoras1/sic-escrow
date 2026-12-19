// SPDX-License-Identifier: MIT
import { CONTRACT, STATUS, readBoard, loadPage, endpoint, deadlineInfo, usdc, matches } from './board.mjs';

const $ = id => document.getElementById(id);
const explorer = 'https://basescan.org/';
const contract = explorer + 'address/' + CONTRACT;
const short = value => value ? value.slice(0, 6) + '…' + value.slice(-4) : 'Unassigned';
let board, custom = '', busy = false;

function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function link(text, href) {
  const a = node('a', text);
  a.target = '_blank';
  a.rel = 'noopener';
  a.href = href;
  return a;
}

function field(title, text) {
  const cell = node('span');
  cell.append(node('span', title, 'mobile'), node('code', short(text)));
  if (text) cell.title = text;
  return cell;
}

function updateTime(el) {
  const { utc, relative } = deadlineInfo(BigInt(el.dataset.seconds));
  el.replaceChildren(node('span', utc.slice(0, 10)), node('small', relative));
  el.title = utc;
}

function row(task) {
  const { id, status, poster, worker, specHash, posted, remaining, deadline, tx } = task;
  const card = node('details', null, status.toLowerCase());
  card.id = 'task-' + id;
  const line = node('summary', null, 'grid');
  const amount = node('b', usdc(posted), 'amount');
  if (posted != null) amount.append(node('small', ' USDC'));
  const date = node('span', null, 'date');
  date.dataset.seconds = deadline;
  updateTime(date);
  line.append(node('b', '#' + id, 'id'), node('span', status, 'badge'), amount, date,
    field('Poster', poster), field('Worker', worker), field('Spec hash', specHash),
    node('span', null, 'arrow'));

  const info = node('dl', null, 'info');
  function add(label, value) {
    const dd = node('dd');
    dd.append(value);
    info.append(node('dt', label), dd);
  }
  add('Deadline', deadlineInfo(deadline).utc);
  add('Poster', link(poster, explorer + 'address/' + poster));
  add('Worker', worker ? link(worker, explorer + 'address/' + worker) : 'Unassigned');
  add('Spec hash', specHash);
  add('In escrow', usdc(remaining) + ' USDC');
  add('BaseScan', tx ? link('Posting transaction ↗', explorer + 'tx/' + tx)
    : link('Read getTask(' + id + ') ↗', contract + '#readContract'));
  card.append(line, info);
  return card;
}

function render() {
  if (!board) return;
  const { tasks, total, head, version } = board;
  const open = tasks.filter(t => t.status === 'Open').length;
  const active = tasks.filter(t => ['Assigned', 'Submitted', 'Disputed'].includes(t.status)).length;
  $('open').textContent = open;
  $('active').textContent = active;
  $('closed').textContent = tasks.length - active - open;
  $('total').textContent = tasks.some(t => t.posted == null) ? '—'
    : usdc(tasks.reduce((sum, task) => sum + task.posted, 0n));
  const time = new Date(head.time * 1000).toISOString().slice(11, 19);
  $('sync').textContent = 'Block ' + head.number.toLocaleString('en-US') + ' · ' + time + ' UTC';
  $('version').textContent = version;
  const filtered = tasks.filter(task => matches(task, $('filter').value, $('query').value));
  const expanded = new Set([...document.querySelectorAll('details[open]')].map(el => el.id));
  $('list').replaceChildren(...filtered.map(task => {
    const card = row(task);
    card.open = expanded.has(card.id);
    return card;
  }));
  if (!filtered.length) {
    $('list').append(node('p', total ? 'No matching tasks in this selection.' : 'No tasks posted yet.', 'empty'));
  }
  $('more').hidden = total === tasks.length;
  $('count').textContent = filtered.length + ' of ' + total + ' tasks' +
    (tasks.length < total ? ' · Counts and filters cover the newest ' + tasks.length : '');
}

async function refresh(older = false) {
  if (busy) return;
  busy = $('refresh').disabled = $('more').disabled = $('settings').disabled = true;
  $('notice').hidden = true;
  $('sync').textContent = older ? 'Loading earlier tasks…' : 'Reading Base mainnet…';
  const messages = [];
  try {
    if (older) await loadPage(board);
    else board = await readBoard(custom);
    if (board.fallback) messages.push('Switched to ' + new URL(board.url).hostname + '.');
    if (board.tasks.some(t => t.posted == null)) {
      messages.push('Some posting logs are unavailable. The posted total is hidden. Try another RPC.');
    }
  } catch {
    messages.push('Unable to read Base. Wait a moment and refresh or change RPC.');
    if (board) messages.push('Showing the last successful snapshot.');
    else {
      $('sync').textContent = 'Connection unavailable';
      $('list').replaceChildren(node('p', 'Could not load tasks.', 'empty'));
    }
  } finally {
    busy = $('refresh').disabled = $('more').disabled = $('settings').disabled = false;
    $('notice').textContent = messages.join(' ');
    $('notice').hidden = !messages.length;
    render();
  }
}

$('contract').href = contract + '#readContract';
$('contract').textContent = CONTRACT + ' ↗';
for (const status of STATUS.slice(1)) $('filter').add(new Option(status, status));
$('filter').onchange = $('query').oninput = render;
$('more').onclick = () => refresh(true);
$('refresh').onclick = () => refresh();
$('settings').onclick = () => {
  $('url').value = custom;
  $('url').setCustomValidity('');
  $('provider').textContent = board ? 'Last snapshot from ' + new URL(board.url).hostname : '';
  dialog.showModal();
};
const dialog = document.querySelector('dialog');
$('cancel').onclick = () => dialog.close();
$('url').oninput = () => $('url').setCustomValidity('');
$('rpc-form').onsubmit = event => {
  event.preventDefault();
  try {
    custom = $('url').value ? endpoint($('url').value) : '';
  } catch {
    $('url').setCustomValidity('Enter an HTTPS endpoint or use localhost for HTTP.');
    $('url').reportValidity();
    return;
  }
  dialog.close();
  refresh();
};
// Reformat relative times locally. Network reads are always user-initiated after load.
setInterval(() => document.querySelectorAll('[data-seconds]').forEach(updateTime), 30000);
refresh();
