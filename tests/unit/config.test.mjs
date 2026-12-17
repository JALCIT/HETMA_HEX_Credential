import { describe, it, expect, vi, afterEach } from 'vitest';

// The site decides from its own address whether to show the LOCAL / TEST badge.
const envFor = async hostname => {
  vi.resetModules();
  vi.stubGlobal('location', { hostname });
  return (await import('../../src/config.js')).config.appEnv;
};
afterEach(() => vi.unstubAllGlobals());

describe('environment', () => {
  it('is production on the live site, development on this computer, preview on preview versions', async () => {
    expect(await envFor('hex-credential.hetma.workers.dev')).toBe('production');
    expect(await envFor('hex.hetma.org')).toBe('production');
    expect(await envFor('127.0.0.1')).toBe('development');
    expect(await envFor('localhost')).toBe('development');
    expect(await envFor('3a5c4292-hex-credential.hetma.workers.dev')).toBe('preview');
  });
});
