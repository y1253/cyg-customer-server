import { fillMissing, usableFields } from './qbo-import.service';

/** step11 part 5 (2026-11-29): a QuickBooks profile only fills what a name has none of. */
describe('QuickBooks profile import', () => {
  it('keeps a phone that is not a number as text', () => {
    expect(
      usableFields([
        { kind: 'PHONE', label: '', value: '(514) 555-0100' },
        { kind: 'PHONE', label: 'Mobile', value: 'ask the office' },
      ]),
    ).toEqual([
      { kind: 'PHONE', label: '', value: '(514) 555-0100' },
      { kind: 'TEXT', label: 'Mobile', value: 'ask the office' },
    ]);
  });

  it('never overwrites what the name has', () => {
    const own = [{ kind: 'PHONE' as const, label: '', value: '+15145550199' }];
    expect(
      fillMissing(own, [
        { kind: 'PHONE', label: '', value: '+15145550100' },
        { kind: 'PHONE', label: 'Mobile', value: '+15145550111' },
        { kind: 'EMAIL', label: '', value: 'a@b.com' },
      ]),
    ).toEqual([
      ...own,
      { kind: 'PHONE', label: 'Mobile', value: '+15145550111' },
      { kind: 'EMAIL', label: '', value: 'a@b.com' },
    ]);
  });
});
