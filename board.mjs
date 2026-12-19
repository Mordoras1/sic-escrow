// SPDX-License-Identifier: MIT
// Only the read surface of src/SICEscrow.sol v0.3.0. No injected wallet.
export const CONTRACT = '0x6a156bb17046cb941b79ac7691b242163f98a472';
export const ENDPOINTS = ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'];
export const STATUS = ['None', 'Open', 'Assigned', 'Submitted', 'Disputed',
  'Accepted', 'Refunded', 'Resolved', 'Cancelled'];
export const PAGE_SIZE = 24;
const TASK_POSTED = '0x07de8ee6900cae3cc430b65d983b76e725019e9352ace666ad09cfbafe5c0c96';
const hex = n => '0x' + n.toString(16);
const word = n => n.toString(16).padStart(64, '0');
const isHash = s => /^0x[0-9a-f]{64}$/i.test(s);
const call = (data, block) => ['eth_call', [{ to: CONTRACT, data }, block]];

export function endpoint(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.username || url.password || url.hash ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
    throw Error('Use HTTPS or a local HTTP endpoint, without credentials.');
  }
  return url.href;
}

// Match responses by ID. A batch response can arrive in any order.
async function batch(url, actions, optional = false) {
  const body = actions.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }));
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
  });
  if (!response.ok) throw Error('RPC HTTP ' + response.status);
  const replies = await response.json();
  if (!Array.isArray(replies)) throw Error('RPC batch not supported');
  const results = new Map(replies.map(r => [r.id, r.result]));
  return body.map(({ id }) => {
    if (results.get(id) == null && !optional) throw Error('RPC failed or rate limited');
    return results.get(id);
  });
}

function integer(value) {
  if (!/^0x[0-9a-f]+$/i.test(value) || !Number.isSafeInteger(Number(value))) {
    throw Error('Invalid integer in RPC response');
  }
  return Number(value);
}

function unpack(data, count) {
  if (typeof data !== 'string' || data.length !== 2 + count * 64 || !/^0x[0-9a-f]+$/i.test(data)) {
    throw Error('Unexpected contract response');
  }
  return data.toLowerCase().slice(2).match(/.{64}/g).map(x => '0x' + x);
}

export function decodeTask(id, data) {
  const [poster, worker, amount, deadline, postedAt, , , status, specHash] = unpack(data, 11);
  const state = integer(status);
  if (!state || !STATUS[state]) throw Error('Unknown task status');
  return {
    id, poster: '0x' + poster.slice(-40), worker: BigInt(worker) ? '0x' + worker.slice(-40) : null,
    posted: BigInt(amount) || null, remaining: BigInt(amount), deadline: BigInt(deadline),
    postedAt: integer(postedAt), status: STATUS[state], specHash, tx: null
  };
}

// On settlement amount is cleared. Look up the original deposit, never infer a
// zero reward. Base currently produces five blocks per second. This estimate
// only narrows the search. A matching log must supply the actual values.
function postingQuery(task, head) {
  const target = head.number - (head.time - task.postedAt) * 5;
  return ['eth_getLogs', [{
    address: CONTRACT, topics: [TASK_POSTED, '0x' + word(task.id)],
    fromBlock: hex(Math.max(0, target - 6)), toBlock: hex(Math.min(head.number, target + 6))
  }]];
}

export function addPosting(task, logs) {
  if (!Array.isArray(logs)) return;
  for (const log of logs) {
    if (log?.removed || log?.address?.toLowerCase() !== CONTRACT ||
        log.topics?.[0]?.toLowerCase() !== TASK_POSTED ||
        log.topics?.[1] !== '0x' + word(task.id) ||
        log.topics?.[2]?.toLowerCase() !== '0x' + word(BigInt(task.poster)) ||
        !isHash(log.transactionHash)) continue;
    const [amount, deadline, specHash] = unpack(log.data, 4);
    if (task.deadline !== BigInt(deadline) || task.specHash !== specHash) continue;
    task.posted = BigInt(amount);
    task.tx = log.transactionHash;
    return;
  }
}

async function postings(tasks, head, providers) {
  for (const url of providers) {
    const missing = tasks.filter(t => t.posted === null);
    if (!missing.length) return;
    try {
      const logs = await batch(url, missing.map(t => postingQuery(t, head)), true);
      missing.forEach((t, i) => addPosting(t, logs[i]));
    } catch {
      // Keep the confirmed task state even if history is unavailable.
    }
  }
}

async function snapshot(url) {
  const [chain, latest] = await batch(url, [
    ['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]]
  ]);
  if (integer(chain) !== 8453) throw Error('RPC is not on Base mainnet');
  const head = { number: integer(latest.number), time: integer(latest.timestamp) };
  // bytes4(keccak256(signature)) for VERSION(), nextTaskId() and getTask(uint256).
  const [encoded, next] = await batch(url, [
    call('0xffa1ad74', latest.number), call('0xfdc3d8d7', latest.number)
  ]);
  const [offset, length, version] = unpack(encoded, 3);
  const name = 'SICEscrow-0.3.0';
  const expected = Array.from(new TextEncoder().encode(name), b => b.toString(16)).join('');
  if (integer(offset) !== 32 || integer(length) !== name.length ||
      version !== '0x' + expected.padEnd(64, '0')) throw Error('Unsupported escrow version');
  const total = integer(next) - 1;
  if (total < 0) throw Error('Invalid task counter');
  return { url, version: name, head, total, tasks: [] };
}

export async function loadPage(board) {
  const { head, total, url, tasks } = board;
  const top = total - tasks.length;
  const page = [];
  for (let id = top; id > Math.max(0, top - PAGE_SIZE); id -= 8) {
    const ids = Array.from({ length: Math.min(8, id) }, (_, i) => id - i);
    const raw = await batch(url, ids.map(n => call('0x1d65e77e' + word(n), hex(head.number))));
    const rows = raw.map((value, i) => decodeTask(ids[i], value));
    await postings(rows, head, [url, ...ENDPOINTS.filter(u => u !== url)].slice(0, 2));
    page.push(...rows);
  }
  tasks.push(...page);
}

export async function readBoard(custom) {
  let last;
  for (const url of [...new Set([custom, ...ENDPOINTS].filter(Boolean))]) {
    try {
      const board = await snapshot(url);
      await loadPage(board);
      return { ...board, fallback: Boolean(last) };
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

export function usdc(n) {
  if (n == null) return 'Unavailable';
  const digits = n.toString().padStart(7, '0');
  return digits.slice(0, -6) + '.' + digits.slice(-6).replace(/0+$/, '').padEnd(2, '0');
}

export function deadlineInfo(seconds, now = Date.now()) {
  if (seconds > 8640000000000n) return { utc: seconds + ' Unix seconds', relative: 'Far future' };
  const ms = Number(seconds) * 1000;
  const utc = new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
  const diff = (ms - now) / 1000;
  const [unit, scale] = Math.abs(diff) >= 86400 ? ['day', 86400]
    : Math.abs(diff) >= 3600 ? ['hour', 3600]
    : Math.abs(diff) >= 60 ? ['minute', 60] : ['second', 1];
  const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
    .format(Math.trunc(diff / scale), unit);
  return { utc, relative };
}

export function matches(task, filter, query) {
  if (filter && task.status !== filter) return false;
  const key = query.trim().toLowerCase();
  if (/^#?\d+$/.test(key)) return key.replace(/^#/, '') === String(task.id);
  return !key ||
    [task.poster, task.worker, task.specHash].some(s => s?.includes(key));
}
