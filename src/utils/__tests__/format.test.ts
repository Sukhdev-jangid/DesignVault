import { describe, expect, it } from 'vitest';
import { formatBytes, formatDurationMs } from '@/utils/format';

describe('format utilities', () => {
  it('formats byte counts cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB');
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.5 GB');
  });

  it('formats elapsed durations cleanly', () => {
    expect(formatDurationMs(42)).toBe('42 ms');
    expect(formatDurationMs(1250)).toBe('1.25 s');
  });
});
