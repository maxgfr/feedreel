import { describe, expect, it } from 'vitest';
import { musicFilters } from './music';

describe('musicFilters', () => {
  it('fades at both ends, never for more than half of the video', () => {
    expect(musicFilters(10, 1.5, 1)).toBe('volume=1,afade=t=in:st=0:d=1.5,afade=t=out:st=8.500:d=1.5');
    expect(musicFilters(2, 5, 0.5)).toBe('volume=0.5,afade=t=in:st=0:d=1,afade=t=out:st=1.000:d=1');
  });

  it('does not fade when the fade is set to 0', () => {
    expect(musicFilters(10, 0)).toBe('volume=1');
  });
});
