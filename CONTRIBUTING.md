# Contributing

Thanks for wanting to help. Small fixes are as welcome as big ones, and you do not need to know cryptography for most of them.

## Good places to start

- **Fix a sentence.** The interface speaks seven languages. The texts are in `src/locales/<language>.json`, one line per text. Change the value, keep the key, and leave placeholders such as `{name}` and `[label](link)` targets as they are. You can do this in the GitHub editor without installing anything.
- **Report a problem.** Say what you did, what happened, and which browser you use. Please leave out real links, passwords and room names.
- **Pick an issue** labelled [`good first issue`](https://github.com/danielsebesta/encrypt/labels/good%20first%20issue).
- **Ask or suggest something** in [Discussions](https://github.com/danielsebesta/encrypt/discussions).

Found a security problem? Do not open an issue. Write to [security@encrypt.click](mailto:security@encrypt.click).

## Setting it up

You need Node 24 and pnpm 10 through corepack.

```bash
corepack enable
pnpm install
pnpm dev
```

`pnpm dev` runs without chat and whiteboard rooms. For those, use `pnpm build` and then `pnpm preview`.

## Before you open a pull request

```bash
pnpm test
pnpm check
pnpm build
```

- Every text a visitor can read lives in `src/locales/`. `en.json` is the source, and the other six files need the same keys. If you do not speak a language, say so in the pull request and we will sort it out together.
- Use the existing components and colours from `src/styles/global.css`.
- Changes to encryption, key handling or data formats need a conversation first. Open an issue before you write the code.
- Keep a pull request to one thing. It gets reviewed faster.
