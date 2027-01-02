# Beluga's start page

This is the whole of <https://beluga-labs.github.io/>, the page that opens [Beluga](https://github.com/beluga-labs/beluga) on a phone or in any browser. You scan a code on your computer, and the page connects your phone to it.

- **The code comes only from here.** Your computer sends your projects and chats, never code for the page to run.
- **Nothing of yours comes here.** The page is files and nothing else: no server, no account, no cookies, no statistics. What your phone and your computer say to each other is encrypted between the two.
- **Nothing is written here by hand.** Every file is built from [beluga-labs/beluga](https://github.com/beluga-labs/beluga), from the tag of a release. Please send changes and questions there, not here.

## What's in it

| | |
|---|---|
| `index.html`, `start-….js`, `start-….css`, `sw.js`, `link.js` | The start page itself. Its source is `packages/start` in the Beluga repository. |
| `v/3.17.0.json` | Which build belongs to that version of Beluga. |
| `v/<build>/` | That build's pages, and `files.json`: each file it uses, with its size and SHA-256. Your phone checks every file against this list. |
| `assets/`, `companion/`, `files/` | The files the builds share. Each is named by what's in it, and never changes. |

The newest 30 versions are here. With an older one, Beluga opens in another way until you update it.

## Check it yourself

You can build the same files and compare them with what this page serves, byte by byte. You need Git and Node 24. Use the newest version's tag; 3.17.0 stands for it here.

```sh
git clone --branch v3.17.0-mac --depth 1 https://github.com/beluga-labs/beluga
cd beluga
npm ci && npm ci --prefix packages/mac && npm ci --prefix packages/companion
npm run build --prefix packages/mac
npm run build:web --prefix packages/companion
node scripts/publish-start-page.mjs --out ../my-start-page
node scripts/publish-start-page.mjs --check https://beluga-labs.github.io/ --against ../my-start-page
```

The last command names every file that differs. Releases are built on a Mac, so compare on a Mac. If a file differs there, please [tell us](SECURITY.md).

To check only that each file is what its list says, run the last command without `--against`.

## License

MIT, as Beluga itself. See [LICENSE](LICENSE).
