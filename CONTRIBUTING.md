# Contributing

Keep runtime dependencies at zero (no native modules).

## Running locally

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## Pull requests

Use mocked `fetch` and synthetic fixtures in `test/`. Never commit real tokens or private channel exports.
