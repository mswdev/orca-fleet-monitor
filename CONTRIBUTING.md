# Contributing

## Reporting a bug

[Open an issue](https://github.com/mswdev/orca-fleet-monitor/issues) with the system you are on, the version of Orca and of Fleet Monitor, what the panel shows, and what your system's own monitor shows at the same time. Remove host names and addresses from screenshots and logs.

## Proposing a change

For anything larger than a small fix, open an issue before you write code. A feature has to work on macOS, Linux and Windows and in every language, so larger ones are often rebuilt here instead of merged. You are credited in the changelog either way.

Pull requests go to `develop`, not `main`. Before you open one:

- Run the typecheck, the tests and the validation below.
- Add a test that fails without your change.
- Put any new text in `panel/locales/en.mjs`. One test then fails until every language has it. If you cannot translate it, say so in the pull request and leave that test failing.
- Add before and after pictures if the panel looks different.

## Translating

To add a language, copy `panel/locales/en.mjs`, translate it, and add it to `panel/locales/index.mjs` and to the `language` setting in `orca-plugin.json`. Check it with `node tools/check-locale.mjs panel/locales/<id>.mjs`. In Claude Code, the `fleet-translator` agent can write it for you.

## Development

```sh
npm install              # type-checking only; there are no runtime dependencies
npm run typecheck
orca plugin test .
orca plugin validate .
npm run preview          # the panel with sample data, at http://127.0.0.1:4173/tools/preview/
```

There is no build step: Orca runs the TypeScript as it is. Use `npm run typecheck` and not `npx tsc`, because Orca refuses the symlinks that npm would make for it.

- `src/` is the worker, with one set of readers for each system. `src/ssh.ts` sends those same readers to a machine read over SSH.
- `panel/` is plain HTML, CSS and JavaScript.
- `test/` has the tests, with synthetic data only.
- `tools/smoke-system.ts` runs the real readers on this computer and prints what they find. CI runs it on macOS, Linux and Windows.
- `tools/preview/shoot-readme.mjs` and `tools/shoot-preview.mjs` retake the images in the README and in the listing. They need Chrome, and `ffmpeg` for the animation.
