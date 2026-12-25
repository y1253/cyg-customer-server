import { assemble } from '../statement-extractor';
import {
  accountFromFilename,
  parseNumber,
  readTableStatement,
  type Word,
} from './table-statement';

/** A left-aligned word starting at x0. */
const w = (text: string, x0: number, y: number): Word => ({
  text,
  x0,
  x1: x0 + text.length * 4,
  y,
  size: 8,
});
/** A right-aligned number ending at x1 (Excel right-aligns figures). */
const n = (text: string, x1: number, y: number): Word => ({
  text,
  x0: x1 - text.length * 4,
  x1,
  y,
  size: 8,
});
const words = (text: string, x0: number, y: number): Word[] => {
  let x = x0;
  return text.split(' ').map((t) => {
    const out = w(t, x, y);
    x += t.length * 4 + 4;
    return out;
  });
};

/** Chase's own activity export: Details | Posting Date | Description | Amount | Type | Balance. */
function chaseRow(
  y: number,
  details: string,
  date: string,
  desc: string,
  amount: string,
  type: string,
  balance: string | null,
): Word[] {
  return [
    w(details, 10, y),
    w(date, 60, y),
    ...words(desc, 110, y),
    n(amount, 330, y),
    w(type, 340, y),
    ...(balance ? [n(balance, 460, y)] : []),
  ];
}

const chaseHeader = (y: number, withBalance = true): Word[] => [
  w('Details', 10, y),
  w('Posting', 60, y),
  w('Date', 92, y),
  w('Description', 110, y),
  w('Amount', 306, y),
  w('Type', 340, y),
  ...(withBalance ? [w('Balance', 430, y)] : []),
  w('Check', 470, y),
  w('or', 494, y),
  w('Slip', 504, y),
  w('#', 522, y),
];

describe('parseNumber', () => {
  it.each([
    ['1,234.50', 1234.5],
    ['-41.1', -41.1],
    ['(25.00)', -25],
    ['172.35-', -172.35],
    ['$5', 5],
    ['0', 0],
  ])('%s → %p', (t, v) => expect(parseNumber(t)).toBe(v));
  it.each(['02/20', 'ACH_DEBIT', '12/17/2026', 'ST-X9', ''])(
    '%s is not a number',
    (t) => expect(parseNumber(t)).toBeNull(),
  );
});

describe('accountFromFilename', () => {
  it('reads a bank export name', () => {
    expect(accountFromFilename('Chase1234_Activity_20261217 (2).pdf')).toEqual({
      bankName: 'Chase',
      accountName: 'Chase 1234',
    });
    expect(accountFromFilename('TD6846.pdf.pdf')).toEqual({
      bankName: 'TD',
      accountName: 'TD 6846',
    });
  });
  it('refuses years and generic words', () => {
    expect(accountFromFilename('Statement 2026-03.pdf')).toBeNull();
    expect(accountFromFilename('EasyWeb.pdf')).toBeNull();
    expect(accountFromFilename('Activity1234.pdf')).toBeNull();
  });
});

describe('readTableStatement', () => {
  it('reads Chase newest-first with blank balances on pending rows (#828)', () => {
    const page = [
      ...chaseHeader(10),
      ...chaseRow(
        20,
        'DEBIT',
        '12/17/2026',
        'POS DEBIT',
        '-10',
        'MISC_DEBIT',
        null,
      ),
      ...chaseRow(
        30,
        'CREDIT',
        '12/17/2026',
        'SHOPIFY TRANSFER',
        '1633.78',
        'ACH_CREDIT',
        null,
      ),
      ...chaseRow(
        40,
        'DEBIT',
        '12/16/2026',
        'Zelle payment to Acme',
        '-35',
        'QUICKPAY_DEB',
        '4077.51',
      ),
      ...chaseRow(
        50,
        'CREDIT',
        '12/16/2026',
        'SHOPIFY TRANSFER',
        '773.47',
        'ACH_CREDIT',
        '4112.51',
      ),
      ...chaseRow(
        60,
        'DEBIT',
        '12/15/2026',
        'CITI PAYMENT',
        '-3000',
        'ACH_DEBIT',
        '3339.04',
      ),
      ...chaseRow(
        70,
        'CREDIT',
        '12/15/2026',
        'BANKCARD DEPOSIT',
        '193.82',
        'ACH_CREDIT',
        '6339.04',
      ),
      ...chaseRow(
        80,
        'CHECK',
        '12/14/2026',
        'CHECK 264',
        '-200',
        'CHECK_PAID',
        '6145.22',
      ),
      n('264', 530, 80),
    ];
    const t = readTableStatement([page], 'Chase1234_Activity_20261217.pdf')!;
    expect(t.rows).toBe(7);
    const rows = t.pages[0].transactions;
    expect(rows.map((r) => r.amount)).toEqual([
      -10, 1633.78, -35, 773.47, -3000, 193.82, -200,
    ]);
    expect(rows[0].balanceAfter).toBeNull();
    expect(rows[2]).toMatchObject({
      postingDate: '2026-12-16',
      description: 'Zelle payment to Acme',
      balanceAfter: 4077.51,
    });
    // The check number past the money is not part of the description.
    expect(rows[6].description).toBe('CHECK 264');
    expect(t.types[0][2]).toBe('QUICKPAY_DEB');
    expect(t.pages[0]).toMatchObject({
      bankName: 'Chase',
      accountName: 'Chase 1234',
      periodStart: '2026-12-14',
      periodEnd: '2026-12-17',
    });
    expect(assemble(t.pages).verification.verification).toBe('VERIFIED');
  });

  it('finds a Balance column the header does not name (#829), over two pages', () => {
    const p1 = [
      ...chaseHeader(10, false),
      ...chaseRow(
        20,
        'DEBIT',
        '02/02/2026',
        'Online Transfer to CHK',
        '-800',
        'ACCT_XFER',
        '-800',
      ),
      ...chaseRow(
        30,
        'DEBIT',
        '02/02/2026',
        'GOOGLE Workspace',
        '-41.1',
        'DEBIT_CARD',
        '-841.1',
      ),
      ...chaseRow(
        40,
        'CREDIT',
        '02/02/2026',
        'SHOPIFY TRANSFER',
        '779.35',
        'ACH_CREDIT',
        '-61.75',
      ),
    ];
    const p2 = [
      ...chaseRow(
        20,
        'CREDIT',
        '02/03/2026',
        'SHOPIFY TRANSFER',
        '2586.33',
        'ACH_CREDIT',
        '2524.58',
      ),
      ...chaseRow(
        30,
        'DEBIT',
        '02/04/2026',
        'WIRE FEE',
        '-40',
        'FEE_TRANSACT',
        '2484.58',
      ),
      ...chaseRow(
        40,
        'DEBIT',
        '02/04/2026',
        'SHOPIFY CHARGE',
        '-207.25',
        'DEBIT_CARD',
        '2277.33',
      ),
    ];
    const t = readTableStatement([p1, p2], 'activity.pdf')!;
    expect(t.rows).toBe(6);
    expect(t.pages[1].transactions[0]).toMatchObject({
      amount: 2586.33,
      balanceAfter: 2524.58,
    });
    expect(t.pages[0].accountName).toBeNull();
    expect(assemble(t.pages).verification.verification).toBe('VERIFIED');
  });

  it('takes "opening balance" / "Ending balance" lines as the printed figures (#836)', () => {
    // Posting Date | Description | Details | Type | Amount | running balance
    const row = (
      y: number,
      date: string,
      desc: string,
      details: string,
      type: string,
      amount: string | null,
      balance: string,
    ): Word[] => [
      w(date, 20, y),
      ...words(desc, 70, y),
      ...(details ? [w(details, 300, y)] : []),
      ...(type ? [w(type, 350, y)] : []),
      ...(amount ? [n(amount, 460, y)] : []),
      n(balance, 520, y),
    ];
    const page = [
      w('Posting', 20, 10),
      w('Date', 52, 10),
      w('Description', 70, 10),
      w('Details', 300, 10),
      w('Type', 350, 10),
      w('Amount', 436, 10),
      w('running', 470, 10),
      w('balance', 500, 10),
      ...row(20, '02/02/2026', 'opening balance', '', '', null, '0'),
      ...row(
        30,
        '02/02/2026',
        'Online Transfer',
        'DEBIT',
        'ACCT_XFER',
        '-800',
        '-800',
      ),
      ...row(
        40,
        '02/02/2026',
        'BANKCARD',
        'DEBIT',
        'ACH_DEBIT',
        '-371.56',
        '-1171.56',
      ),
      ...row(
        50,
        '02/03/2026',
        'Shopify',
        'CREDIT',
        'ACH_CREDIT',
        '2586.33',
        '1414.77',
      ),
      ...row(
        60,
        '02/04/2026',
        'WIRE FEE',
        'DEBIT',
        'FEE_TRANSACT',
        '-40',
        '1374.77',
      ),
      ...row(
        70,
        '02/04/2026',
        'Zelle payment',
        'DEBIT',
        'QUICKPAY_DEB',
        '-20',
        '1354.77',
      ),
      ...row(80, '02/04/2026', 'Ending balance', '', '', null, '1354.77'),
    ];
    const t = readTableStatement([page], 'x.pdf')!;
    expect(t.rows).toBe(5);
    expect(t.pages[0].stated).toMatchObject({
      openingBalance: 0,
      closingBalance: 1354.77,
    });
    expect(t.pages[0].transactions[0].description).toBe('Online Transfer');
    const out = assemble(t.pages);
    expect(out.verification.verification).toBe('VERIFIED');
    expect(out.transactions).toHaveLength(5);
  });

  it('adds a wrapped description line to its row', () => {
    const page = [
      ...chaseHeader(10),
      ...chaseRow(
        20,
        'DEBIT',
        '02/02/2026',
        'Transfer',
        '-800',
        'ACCT_XFER',
        '-800',
      ),
      ...words('to savings', 110, 28),
      ...chaseRow(40, 'DEBIT', '02/02/2026', 'Fee', '-5', 'FEE', '-805'),
      ...chaseRow(50, 'DEBIT', '02/02/2026', 'Fee', '-5', 'FEE', '-810'),
      ...chaseRow(60, 'DEBIT', '02/02/2026', 'Fee', '-5', 'FEE', '-815'),
      ...chaseRow(70, 'DEBIT', '02/02/2026', 'Fee', '-5', 'FEE', '-820'),
    ];
    const t = readTableStatement([page], 'x.pdf')!;
    expect(t.pages[0].transactions[0].description).toBe('Transfer to savings');
  });

  it('is not a table without a header, or with prose around the rows', () => {
    const rows = [20, 30, 40, 50, 60].flatMap((y, i) =>
      chaseRow(
        y,
        'DEBIT',
        '02/02/2026',
        'Fee',
        '-5',
        'FEE',
        String(-5 * (i + 1)),
      ),
    );
    expect(readTableStatement([rows], 'x.pdf')).toBeNull();
    const prose = [100, 110, 120, 130, 140, 150].flatMap((y) =>
      words('Thank you for banking with us, call 1 800 555 1234', 10, y),
    );
    expect(
      readTableStatement([[...chaseHeader(10), ...rows, ...prose]], 'x.pdf'),
    ).toBeNull();
  });

  it('a table whose balance does not follow its rows is left for the AI (MISMATCH)', () => {
    const page = [
      ...chaseHeader(10),
      ...chaseRow(20, 'DEBIT', '02/02/2026', 'A', '-10', 'X', '-10'),
      ...chaseRow(30, 'DEBIT', '02/02/2026', 'B', '-10', 'X', '-20'),
      ...chaseRow(40, 'DEBIT', '02/02/2026', 'C', '-10', 'X', '-30'),
      ...chaseRow(50, 'DEBIT', '02/02/2026', 'D', '-10', 'X', '-40'),
      ...chaseRow(60, 'DEBIT', '02/02/2026', 'E', '-10', 'X', '-50'),
      ...chaseRow(70, 'DEBIT', '02/02/2026', 'F', '-10', 'X', '-60'),
      ...chaseRow(80, 'DEBIT', '02/02/2026', 'G', '-10', 'X', '-70'),
      ...chaseRow(90, 'DEBIT', '02/02/2026', 'H', '-10', 'X', '-80'),
      ...chaseRow(100, 'DEBIT', '02/02/2026', 'I', '-10', 'X', '-90'),
      ...chaseRow(110, 'DEBIT', '02/02/2026', 'J', '-10', 'X', '-500'),
    ];
    const t = readTableStatement([page], 'x.pdf')!;
    expect(t).not.toBeNull();
    expect(assemble(t.pages).verification.verification).toBe('MISMATCH');
  });
});
