# Static renderer for the shared client

This opt-in extension uses the public SDK for the article layout, SSR and hydration. It receives the prepared page, table of contents, document head and publication URLs from the CLI. The CLI still processes the source Markdown, includes and plugins, then emits the publication.

Install the CLI and extension in the documentation project. An ordinary build uses the default renderer. Enable the shared client by passing the extension name.

```sh
npx yfm build -i docs -o out/legacy --base-href /nested/
npx yfm build -i docs -o out/shared --base-href /nested/ --extensions @diplodoc/cli-extension
```

The two directories can be served by an ordinary static web server. The extension ships its server renderer and Vite browser manifest with its chunks. At publication time it copies the browser assets to `_bundle/new-client/`. Its `@diplodoc/client-next` dependency is an npm alias for version 6 of `@diplodoc/client`. The current CLI uses the established version 5 exports for its default renderer.

## Development

From this package directory run `npm install`, `npm run typecheck`, `npm test` and `npm pack` against a registry containing the selected SDK and compatible UI packages. The development SDK locator is in `package.json`; replace it with the approved registry release when that release is available.

Install the generated extension archive together with the packed CLI in an empty npm project. After installing Playwright's Chromium, run the browser contract from this directory:

```sh
npx playwright install chromium
npm run test:package -- /path/to/clean-installation
```

It builds both modes from the same Markdown project and exercises their nested publications over HTTP. It verifies the SSR heading, source links, browser history and interactive tabs as well as the content type and bytes of loaded JavaScript and CSS.
