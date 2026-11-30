import { extensionOf, storagePublicId } from './media.identity';

describe('asset identity', () => {
  it('is a pure function of asset id + resource type + extension', () => {
    const id = 'abcdef12-3456-7890-abcd-ef1234567890';
    expect(storagePublicId(id, 'raw', 'pdf', 'assets')).toBe(
      `assets/ab/${id}.pdf`,
    );
    expect(storagePublicId(id, 'image', 'png', 'assets')).toBe(`assets/ab/${id}`);
    expect(storagePublicId(id, 'video', null, 'assets')).toBe(`assets/ab/${id}`);
  });

  it('derives an extension from the filename, then the mime type', () => {
    expect(extensionOf('Report.PDF', null)).toBe('pdf');
    expect(extensionOf(null, 'image/png')).toBe('png');
    expect(extensionOf('no-extension', 'application/pdf')).toBe('pdf');
    expect(extensionOf('weird.!!!', null)).toBeNull();
  });
});
