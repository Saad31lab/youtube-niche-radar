# Contributing to Niche Radar

Thanks for helping. The most useful contributions are:

- **Parser fixes.** YouTube and YouTube Studio change their pages often. If a stage starts returning nothing, the fix is usually in the card parsers in `research/lib.mjs` or the page-text reading in `research/daily.mjs`.
- **Niche examples.** A new entry for `research/niche_config.example.json` with keywords, disqualify words and, if it fits, a news block, for a niche that is not covered yet.
- **Platform support.** Thumbnail reading is macOS-only today; a Windows or Linux reader with the same output shape would help.
- **Bug reports** with the `run.log` lines around the failure.

## Before you start

- Open an issue first for anything larger than a small fix, so we can agree on the approach.
- The tool has no dependencies on purpose. Please do not add npm packages without discussing it first.
- Node.js 22 or newer.

## Making a change

1. Fork the repository and create a branch from `main`.
2. Make the change. Keep everything niche-specific in the config file, not in the code.
3. Check the syntax of what you touched: `node --check research/<file>.mjs`.
4. If you can, do one real run (`node research/daily.mjs <niche> --quick`) and say in the pull request what you tested and on which OS.
5. Open a pull request that explains what changed and why.

## Never commit personal data

Your `research/niche_config.json`, everything under `research/data/`, browser profile ids, proxy details, channel analytics and screenshots of your Studio stay on your computer. `.gitignore` covers the usual files; check `git status` before you commit. When you paste log lines into an issue, remove anything that identifies your account.

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Be kind and assume good intent.
