import { describe, it, expect } from 'vitest';
import {
  convertToGithubName,
  convertToDisplayName,
  parseIndexDate,
  formatIndexDate,
} from '../src/js/projectNameUtils.js';

describe('projectNameUtils', () => {
  describe('convertToGithubName', () => {
    it('should replace single space with underscore', () => {
      expect(convertToGithubName('My Project')).toBe('My_Project');
    });

    it('should replace multiple spaces with underscores', () => {
      expect(convertToGithubName('My Cool Project')).toBe('My_Cool_Project');
    });

    it('should replace multiple consecutive spaces with single underscore', () => {
      expect(convertToGithubName('My  Project')).toBe('My_Project');
    });

    it('should leave names without spaces unchanged', () => {
      expect(convertToGithubName('MyProject')).toBe('MyProject');
    });

    it('should leave names with underscores unchanged', () => {
      expect(convertToGithubName('My_Project')).toBe('My_Project');
    });

    it('should handle mixed spaces and underscores', () => {
      expect(convertToGithubName('My_Cool Project')).toBe('My_Cool_Project');
    });

    it('should handle leading and trailing spaces', () => {
      expect(convertToGithubName(' My Project ')).toBe('_My_Project_');
    });

    it('should return unchanged if input is empty string', () => {
      expect(convertToGithubName('')).toBe('');
    });

    it('should return unchanged if input is null', () => {
      expect(convertToGithubName(null)).toBe(null);
    });

    it('should return unchanged if input is undefined', () => {
      expect(convertToGithubName(undefined)).toBe(undefined);
    });
  });

  describe('convertToDisplayName', () => {
    it('should replace single underscore with space', () => {
      expect(convertToDisplayName('My_Project')).toBe('My Project');
    });

    it('should replace multiple underscores with spaces', () => {
      expect(convertToDisplayName('My_Cool_Project')).toBe('My Cool Project');
    });

    it('should leave names without underscores unchanged', () => {
      expect(convertToDisplayName('MyProject')).toBe('MyProject');
    });

    it('should leave names with spaces unchanged', () => {
      expect(convertToDisplayName('My Project')).toBe('My Project');
    });

    it('should handle mixed underscores and spaces', () => {
      expect(convertToDisplayName('My_Cool Project')).toBe('My Cool Project');
    });

    it('should handle leading and trailing underscores', () => {
      expect(convertToDisplayName('_My_Project_')).toBe(' My Project ');
    });

    it('should return unchanged if input is empty string', () => {
      expect(convertToDisplayName('')).toBe('');
    });

    it('should return unchanged if input is null', () => {
      expect(convertToDisplayName(null)).toBe(null);
    });

    it('should return unchanged if input is undefined', () => {
      expect(convertToDisplayName(undefined)).toBe(undefined);
    });
  });

  describe('round-trip conversion', () => {
    it('should maintain consistency when converting back and forth', () => {
      const original = 'My Cool Project';
      const github = convertToGithubName(original);
      const display = convertToDisplayName(github);
      expect(display).toBe(original);
    });

    it('should handle already underscore-formatted names', () => {
      const original = 'My_Cool_Project';
      const github = convertToGithubName(original);
      const display = convertToDisplayName(github);
      expect(github).toBe(original); // No change for github conversion
      expect(display).toBe('My Cool Project'); // Converts to spaces
    });
  });

  describe('parseIndexDate', () => {
    it('reads a Python ordinal day', () => {
      expect(parseIndexDate('739959').toISOString()).toBe('2026-12-09T00:00:00.000Z');
      expect(parseIndexDate(739959).toISOString()).toBe('2026-12-09T00:00:00.000Z');
    });

    it('reads ISO dates with microseconds and from GitHub', () => {
      expect(parseIndexDate('2026-12-09T16:05:56.010507Z').toISOString()).toBe(
        '2026-12-09T16:05:56.010Z',
      );
      expect(parseIndexDate('2026-09-16T21:06:02Z').toISOString()).toBe(
        '2026-09-16T21:06:02.000Z',
      );
    });

    it('reads month/day/year', () => {
      expect(parseIndexDate('12/09/2026').toISOString()).toBe('2026-12-09T00:00:00.000Z');
    });

    it('returns null for missing or unreadable values', () => {
      expect(parseIndexDate(undefined)).toBeNull();
      expect(parseIndexDate('')).toBeNull();
      expect(parseIndexDate('not a date')).toBeNull();
      expect(formatIndexDate(null)).toBe('N/A');
    });

    it('orders mixed formats by time, not as text', () => {
      const dates = ['739953', '2026-12-09T17:17:04.845728Z', '2026-09-16T21:06:02Z'];
      const sorted = [...dates].sort(
        (a, b) => parseIndexDate(b).getTime() - parseIndexDate(a).getTime(),
      );
      expect(sorted).toEqual(['2026-12-09T17:17:04.845728Z', '739953', '2026-09-16T21:06:02Z']);
    });
  });
});
