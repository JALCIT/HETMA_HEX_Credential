// Browser-visible configuration. Nothing secret ever goes here.
// The environment comes from the site's own address, so a build can never show the
// local-only notes on the live site: localhost is development, *.workers.dev preview
// versions (a version prefix before the Worker name) are preview, everything else production.
const host = typeof location === 'undefined' ? '' : location.hostname;
const fromHost = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host) ? 'development'
  : /^[a-z0-9]+-hex-credential\./.test(host) ? 'preview' : 'production';

export const config = {
  appEnv: import.meta.env.VITE_APP_ENV || fromHost, // development | preview | production
};
