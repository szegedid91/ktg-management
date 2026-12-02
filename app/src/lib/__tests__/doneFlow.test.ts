import { describe, it, expect } from 'vitest';
import { pendingOthersAfterDone } from '../tasks';

const A = (worker_id: string, done_at: string | null = null) => ({ worker_id, done_at });

describe('készre jelentés: kik tartják még nyitva a feladatot', () => {
  it('sima többemberes feladat: a többi nyitott sor marad', () => {
    const r = pendingOthersAfterDone([A('me'), A('x'), A('y', '2026-12-01')], new Set(['me']), null);
    expect(r.map((a) => a.worker_id)).toEqual(['x']);
  });
  it('vállalkozó embere jelent készre, csak a vállalkozó sora nyitott még → kész (Daniel szabálya)', () => {
    expect(pendingOthersAfterDone([A('boss'), A('kerti')], new Set(['kerti']), 'boss')).toEqual([]);
  });
  it('két kiosztott ember: az első készre jelentése után a másik még nyitva tartja', () => {
    const r = pendingOthersAfterDone([A('boss'), A('k1'), A('k2')], new Set(['k1']), 'boss');
    expect(r.map((a) => a.worker_id)).toEqual(['k2']);
  });
  it('a vállalkozó jelent készre, az embere még nem: nyitva marad (az embere zárja)', () => {
    const r = pendingOthersAfterDone([A('boss'), A('kerti')], new Set(['boss']), null);
    expect(r.map((a) => a.worker_id)).toEqual(['kerti']);
  });
  it('fiók nélküli embereit a vállalkozó maga jelenti (mineIds-ben vannak)', () => {
    expect(pendingOthersAfterDone([A('boss'), A('nofiok')], new Set(['boss', 'nofiok']), null)).toEqual([]);
  });
});
