import { slugify } from './slug';

describe('slugify', () => {
  it('lowercases and hyphenates', () => {
    expect(slugify('Acme Inc.')).toBe('acme-inc');
    expect(slugify('  Hello, World!  ')).toBe('hello-world');
  });

  it('strips accents', () => {
    expect(slugify('Café Déjà Vu')).toBe('cafe-deja-vu');
  });

  it('trims leading and trailing separators', () => {
    expect(slugify('---Edge Case---')).toBe('edge-case');
  });

  it('caps the length', () => {
    expect(slugify('a'.repeat(200)).length).toBeLessThanOrEqual(60);
  });
});
