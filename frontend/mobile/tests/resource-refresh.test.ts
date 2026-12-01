import { describe, expect, it } from 'vitest';
import { shouldReloadOnFocus } from '../src/hooks/resource-refresh';

describe('focused resource refresh policy', () => {
  it('uses the initial mount request and refreshes only on later focus events', () => {
    expect(shouldReloadOnFocus(false)).toBe(false);
    expect(shouldReloadOnFocus(true)).toBe(true);
  });
});
