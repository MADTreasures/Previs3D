const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Erzeugt eine stabile, kollisionsarme ID wie "fig_k3x9q2m8ab". */
export function newId(prefix: string): string {
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return `${prefix}_${out}`;
}

export const ID_PREFIX = {
  group: 'grp',
  primitive: 'obj',
  prop: 'prop',
  figure: 'fig',
  asset: 'inst',
  light: 'light',
  camera: 'cam',
  assetRecord: 'asset',
  track: 'trk',
  key: 'key',
  clipLayer: 'clip',
  pose: 'pose',
  view: 'view',
  mask: 'mask',
  project: 'prj',
} as const;
