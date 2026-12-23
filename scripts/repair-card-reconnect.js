/*
 * One-time repair (step12.md, 2026-12-23, requests #48): a card connected again before the feed
 * could take over its old rows — C Y G INC's ••5943, connected three times — and the deposits our
 * push doubled in QuickBooks. Runs on the host from the compiled code:
 *
 *   cd ~/cyg-customer-server && node --env-file=.env scripts/repair-card-reconnect.js <command> \
 *     --company=93 --live=23 --old=16,22 --file=/root/repair-93.json
 *
 *   pause             stop sending for the company (BEFORE the deploy: nothing of dist/ is used)
 *   plan              print what `rows` would do; changes nothing
 *   rows              do it: the live connection takes over the old rows, spare copies go
 *   deposits          print the doubled deposits; changes nothing
 *   fix-deposit --id=129   put ONE deposit back to its own lines, and check it
 *   delete --id=123 --row=456 --hand=789   delete ONE Purchase that is in QuickBooks twice
 *                     (from `plan`, after `rows`); the one entered by hand stays
 *   resume            send again, with the ORIGINAL time (a new one would leave rows out)
 *
 * `--file` keeps the paused time and a copy of everything changed or deleted.
 */
const fs = require('node:fs');
const path = require('node:path');
const { PrismaClient } = require('@prisma/client');

const [command, ...rest] = process.argv.slice(2);
const args = Object.fromEntries(
  rest.map((a) => a.replace(/^--/, '').split('=')),
);
const company = Number(args.company);
const live = Number(args.live);
const old = (args.old ?? '').split(',').filter(Boolean).map(Number);
const prisma = new PrismaClient();
const dist = (p) => require(path.join(__dirname, '..', 'dist', p));

const load = () =>
  fs.existsSync(args.file) ? JSON.parse(fs.readFileSync(args.file, 'utf8')) : {};
/** Written before the change it is the copy of. */
const save = (patch) => {
  const next = { ...load(), ...patch };
  fs.writeFileSync(args.file, JSON.stringify(next, null, 1));
};
const keep = (key, value) => save({ [key]: [...(load()[key] ?? []), value] });

const client = () => {
  const { QboSystemClient } = dist('quickbooks-sync/qbo-system.client.js');
  const get = (k) => process.env[k]?.replace(/^["']|["']$/g, '');
  return new QboSystemClient({ get, getOrThrow: get });
};
const day = (d) => (d ? d.toISOString().slice(0, 10) : '');
const cents = (n) => Math.round(Number(n) * 100);
const show = (r) =>
  `#${r.id} ${day(r.postingDate ?? r.pendingDate)} ${Number(r.amount).toFixed(2)} "${r.description.slice(0, 40)}"${r.qboId ? ` QuickBooks ${r.qboType} ${r.qboId}` : ''}`;

async function paused() {
  const q = await prisma.quickBooksAccount.findUniqueOrThrow({
    where: { companyId: company },
    select: { updateQuickbooks: true },
  });
  return q.updateQuickbooks === null;
}

async function rowsOf(accountId) {
  const rows = await prisma.bankTransaction.findMany({
    where: {
      companyId: company,
      splitOfId: null,
      externalId: { not: null },
      statement: { plaidAccountId: accountId, source: 'PLAID', deletedAt: null },
    },
    include: {
      statement: { select: { accountName: true } },
      splits: { select: { id: true } },
      attachments: { select: { id: true } },
      customAnswers: { select: { id: true } },
    },
    orderBy: { id: 'asc' },
  });
  return rows.map((r) => ({
    ...r,
    date: day(r.postingDate ?? r.pendingDate),
    cents: cents(r.amount),
  }));
}

async function build() {
  const { adoptMatches } = dist('bank-feeds/adopt-rows.util.js');
  const { parseQboRefs } = dist('quickbooks-sync/qbo-refs.util.js');
  const account = await prisma.plaidAccount.findUniqueOrThrow({
    where: { id: live },
    include: { item: true },
  });
  if (account.item.companyId !== company || account.item.deletedAt)
    throw new Error('--live is not a connected bank of this company');
  const before = await prisma.plaidAccount.findMany({
    where: { id: { in: old } },
    include: { item: true },
  });
  if (
    before.length !== old.length ||
    before.some(
      (b) =>
        b.item.bookId !== account.item.bookId ||
        !b.item.deletedAt ||
        b.mask !== account.mask ||
        b.kind !== account.kind,
    )
  )
    throw new Error('--old must be disconnected connections of the same card');
  const mine = await rowsOf(live);
  const theirs = (await Promise.all(old.map(rowsOf))).flat();
  // The copy that is in QuickBooks takes the place first; then those with more on them.
  let free = mine.filter((r) => !r.qboId).map((r) => ({ ...r, rowId: r.id, id: r.externalId }));
  const adopt = [];
  const sent = theirs.filter((r) => r.qboId);
  for (const { row, txn } of adoptMatches(sent, free)) adopt.push({ row, txn });
  const used = new Set(adopt.map((a) => a.txn.id));
  free = free.filter((t) => !used.has(t.id));
  // Not sent: a spare copy of a transaction the live connection has.
  const spare = [];
  for (const id of old) {
    const unsent = (await rowsOf(id)).filter((r) => !r.qboId);
    const all = mine.map((r) => ({ ...r, rowId: r.id, id: r.externalId }));
    for (const { row, txn } of adoptMatches(unsent, all)) spare.push({ row, txn });
  }
  const own = (r) => r.splits.length + r.attachments.length + r.customAnswers.length;
  const hand = await prisma.bankTransaction.findMany({
    where: {
      companyId: company,
      splitOfId: null,
      qboId: { not: null },
      statement: { source: 'QUICKBOOKS', deletedAt: null },
    },
  });
  const inTarget = hand
    .filter((r) => parseQboRefs(r.qboRefs).bank?.id === account.qboAccountId)
    .map((r) => ({ ...r, date: day(r.postingDate), cents: cents(r.amount) }));
  const near = (a, b) =>
    a.cents === b.cents && Math.abs(Date.parse(a.date) - Date.parse(b.date)) <= 3 * 86_400_000;
  const twice = [];
  const taken = new Set();
  for (const { row } of adopt) {
    const h = inTarget.find((x) => !taken.has(x.id) && near(x, row));
    if (h) {
      taken.add(h.id);
      twice.push({ row, hand: h });
    }
  }
  const linked = free.filter((t) => {
    const h = inTarget.find((x) => !taken.has(x.id) && near(x, t));
    if (h) taken.add(h.id);
    return !!h;
  });
  const gone = new Set([...adopt.map((a) => a.row.id), ...spare.map((s) => s.row.id)]);
  return {
    account,
    adopt,
    spare: spare.filter((s) => !own(s.row)),
    spareKept: spare.filter((s) => own(s.row)),
    alone: theirs.filter((r) => !gone.has(r.id)),
    twice,
    linked,
    toSend: free.length - linked.length,
  };
}

function print(p) {
  const list = (title, rows) => {
    console.log(`\n${title}: ${rows.length}`);
    rows.forEach((r) => console.log(`  ${r}`));
  };
  console.log(`account #${p.account.id} ••${p.account.mask} → QuickBooks account ${p.account.qboAccountId}`);
  list('Already sent, taken over by the live connection and moved', p.adopt.map((a) => `${show(a.row)} ← live #${a.txn.rowId}`));
  list('Spare copies to remove here (not in QuickBooks)', p.spare.map((s) => show(s.row)));
  list('Spare copies KEPT (they have files, splits or own columns)', p.spareKept.map((s) => show(s.row)));
  list('Old rows with no match in the live connection — left as they are', p.alone.map(show));
  list('IN QUICKBOOKS TWICE: ours, and one entered by hand in the right account', p.twice.map((t) => `ours ${show(t.row)} | by hand ${show(t.hand)}`));
  list('Already entered by hand: will be linked at the send, not added', p.linked.map((t) => `live #${t.rowId} ${t.date} ${Number(t.amount).toFixed(2)} "${t.description.slice(0, 40)}"`));
  console.log(`\nNew in QuickBooks once sending is back on: ${p.toSend}`);
}

async function rows() {
  if (!(await paused())) throw new Error('Pause sending first');
  const { takeOverRow } = dist('bookkeeping/row-takeover.js');
  const p = await build();
  print(p);
  for (const { row, txn } of p.adopt) {
    const mine = await prisma.bankTransaction.findUniqueOrThrow({
      where: { id: txn.rowId },
      include: { splits: true, statement: { select: { accountName: true } } },
    });
    keep('adopted', { old: row, live: mine });
    const { bank: _bank, ...refs } = row.qboRefs ?? {};
    await prisma.$transaction((tx) =>
      takeOverRow(
        tx,
        row.id,
        {
          externalId: mine.externalId,
          statementId: mine.statementId,
          accountName: mine.statement.accountName ?? p.account.accountName,
          position: mine.position,
          postingDate: mine.postingDate,
          pendingDate: mine.pendingDate,
          description: mine.description,
        },
        // Sent again = the same QuickBooks transaction, moved to the picked account.
        { dropId: mine.id, data: { qboHash: null, ...(row.qboRefs ? { qboRefs: refs } : {}) } },
      ),
    );
  }
  for (const { row } of p.spare) {
    keep('removed', row);
    await prisma.bankTransaction.delete({ where: { id: row.id } });
  }
  for (const m of await prisma.bankStatement.findMany({
    where: { plaidAccountId: { in: old }, deletedAt: null },
  })) {
    const left = await prisma.bankTransaction.count({ where: { statementId: m.id, splitOfId: null } });
    keep('months', m);
    if (left)
      await prisma.bankStatement.update({ where: { id: m.id }, data: { transactionCount: left } });
    else await prisma.bankStatement.delete({ where: { id: m.id } });
  }
  console.log('\ndone');
}

async function readDeposit(id) {
  const res = await client().query(company, `select * from Deposit where Id = '${id}'`);
  return res.Deposit?.[0] ?? null;
}

/** The deposit's own lines: the oldest half, when the newer half says the same again. */
function ownLines(d, bankCents) {
  const lines = [...(d.Line ?? [])].sort((a, b) => Number(a.Id) - Number(b.Id));
  const half = lines.slice(0, lines.length / 2);
  const sum = (l) => l.reduce((s, x) => s + cents(x.Amount), 0);
  return lines.length % 2 === 0 &&
    half.length &&
    sum(half) === bankCents &&
    sum(lines.slice(half.length)) === bankCents
    ? half
    : null;
}

async function deposits(onlyId) {
  if (onlyId && !(await paused())) throw new Error('Pause sending first');
  const all = await prisma.bankTransaction.findMany({
    where: {
      companyId: company,
      splitOfId: null,
      qboType: 'Deposit',
      qboError: { not: null },
      ...(onlyId ? { qboId: onlyId } : {}),
    },
    orderBy: { id: 'asc' },
  });
  if (onlyId && !all.length) throw new Error('No such deposit with a problem');
  for (const r of all) {
    const d = await readDeposit(r.qboId);
    const mine = d && ownLines(d, cents(r.amount));
    if (!mine) {
      if (onlyId) throw new Error(`Deposit ${onlyId} is not doubled`);
      continue;
    }
    console.log(`${show(r)}: QuickBooks total ${d.TotalAmt}, lines ${d.Line.map((l) => `${l.Id}: ${l.Amount}`).join(', ')} → keep ${mine.map((l) => l.Id).join(', ')}`);
    if (!onlyId) continue;
    keep('deposits', d);
    const { MetaData, TotalAmt, TxnTaxDetail, domain, sparse, ...body } = d;
    await client().update(company, 'Deposit', d.Id, { ...body, Line: mine }, true);
    const after = await readDeposit(d.Id);
    const ok =
      cents(after.TotalAmt) === cents(r.amount) &&
      after.Line.map((l) => l.Id).sort().join() === mine.map((l) => l.Id).sort().join();
    console.log(`after: total ${after.TotalAmt}, lines ${after.Line.map((l) => `${l.Id}: ${l.Amount}`).join(', ')} — ${ok ? 'OK' : 'NOT AS EXPECTED, stop here'}`);
    if (!ok) process.exitCode = 1;
  }
}

async function main() {
  if (!company || !args.file) throw new Error('--company and --file are required');
  if (command === 'pause') {
    const q = await prisma.quickBooksAccount.findUniqueOrThrow({ where: { companyId: company } });
    if (!q.updateQuickbooks) throw new Error('Sending is off already');
    save({ updateQuickbooks: q.updateQuickbooks });
    await prisma.quickBooksAccount.update({ where: { companyId: company }, data: { updateQuickbooks: null } });
    console.log(`paused (was on since ${q.updateQuickbooks.toISOString()})`);
  } else if (command === 'resume') {
    const at = load().updateQuickbooks;
    if (!at) throw new Error('No saved time in --file');
    if (!(await paused())) throw new Error('Sending is on already');
    await prisma.quickBooksAccount.update({ where: { companyId: company }, data: { updateQuickbooks: new Date(at) } });
    console.log(`sending again, since ${at}`);
  } else if (command === 'plan') print(await build());
  else if (command === 'rows') await rows();
  else if (command === 'deposits') await deposits(null);
  else if (command === 'fix-deposit') {
    if (!/^\d+$/.test(args.id ?? '')) throw new Error('--id is required');
    await deposits(args.id);
  } else if (command === 'delete') {
    // Ours goes from QuickBooks; the row of the one entered by hand takes our row's place here.
    if (!(await paused())) throw new Error('Pause sending first');
    const { takeOverRow } = dist('bookkeeping/row-takeover.js');
    const find = (id) =>
      prisma.bankTransaction.findUniqueOrThrow({
        where: { id: Number(id) },
        include: { statement: true, splits: true },
      });
    const row = await find(args.row);
    const hand = await find(args.hand);
    if (row.companyId !== company || row.qboId !== args.id || row.qboType !== 'Purchase')
      throw new Error('--row is not that Purchase');
    if (
      hand.bookId !== row.bookId ||
      hand.statement.source !== 'QUICKBOOKS' ||
      cents(hand.amount) !== cents(row.amount)
    )
      throw new Error('--hand is not a QuickBooks row of the same amount');
    if (row.statement.plaidAccountId !== live) throw new Error('Run rows first');
    const res = await client().query(company, `select * from Purchase where Id = '${args.id}'`);
    keep('deleted', { row, hand, purchase: res.Purchase?.[0] ?? null });
    if (res.Purchase?.[0]) await client().remove(company, 'Purchase', args.id);
    await prisma.$transaction((tx) =>
      takeOverRow(
        tx,
        hand.id,
        {
          externalId: row.externalId,
          statementId: row.statementId,
          accountName: row.statement.accountName,
          position: row.position,
          postingDate: row.postingDate,
          pendingDate: row.pendingDate,
          description: row.description,
        },
        { dropId: row.id, data: { qboHash: 'pulled' } },
      ),
    );
    console.log(`deleted Purchase ${args.id}; ${args.hand} stands for it now`);
  } else throw new Error(`Unknown command ${command}`);
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
