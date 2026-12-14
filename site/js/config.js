// The site's Google Web client "health-metrics", in project sovereign-web-platform, created by Dinis on 13 Dec 2026
// about 19:30Z (Site__Agent__GCP 4e7b09a, clients.json); its only origin is https://metrics.health.sovereignweb.site.
// signInOpen: public sign-in. Opened once cl-1.security.semgrep had passed the site and the upload check (Q1) passed
// with this client (14 Dec 2026 ~01:01Z: multi-chunk upload, Location and Range readable, cancel leaves no file).
export const config = Object.freeze({
  clientId: '374618197906-rpkv10qeg7g96me2kt8rvi210q0ko9mt.apps.googleusercontent.com',
  signInOpen: true,
  // Keep the sign-in across a reload, in this browser, sealed, for up to the token's hour (G17 v0.10.0 persist 'device';
  // Dinis, 14 Dec 2026 ~00:35Z and ~01:43Z, cl-1.health.conductor decisions.md f768ac6 and 2b3cdbf). The privacy page says so.
  staySignedIn: true,
});
