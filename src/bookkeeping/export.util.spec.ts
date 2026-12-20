import { excelCustomCell, netOf } from './export.service';

describe('netOf', () => {
  it('adds in whole cents', () => {
    expect(netOf([{ amount: 90.91 }, { amount: 9.09 }])).toBe(100);
    expect(netOf([{ amount: 0.1 }, { amount: 0.2 }])).toBe(0.3);
  });
});

describe('excelCustomCell (step8 2026-12-20)', () => {
  it('turns a DATE answer into a date and leaves everything else as text', () => {
    expect(excelCustomCell('DATE', '2026-12-20')).toEqual(new Date('2026-12-20T00:00:00Z'));
    expect(excelCustomCell('DATE', '')).toBe('');
    expect(excelCustomCell('TEXT', '2026-12-20')).toBe('2026-12-20');
    expect(excelCustomCell(undefined, 'x')).toBe('x');
  });
});
