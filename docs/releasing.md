# Releasing Fable

Release Please reads the Conventional Commit messages on `develop` and owns
`version.txt`, `bot/package.json`, `CHANGELOG.md` and every Git tag. Do not edit
those files by hand, except for the one-time 1.0.0 bootstrap described below.

## Commit types and version impact

| Commit | Release | Version change |
| --- | --- | --- |
| `fix: ...` | patch | `1.0.0` -> `1.0.1` |
| `feat: ...` | minor | `1.0.0` -> `1.1.0` |
| `feat!: ...` or a `BREAKING CHANGE:` footer | major | `1.0.0` -> `2.0.0` |
| `perf: ...` | patch | `1.0.0` -> `1.0.1` |
| `revert: ...` | patch | `1.0.0` -> `1.0.1` |
| `refactor: ...`, `docs: ...`, `test: ...`, `ci: ...`, `chore: ...`, `style: ...`, `build: ...` | none | no release |

Do not use a scope. This repository is Fable, so `feat: ...` is enough and the
changelog entries stay short. A change with more than one commit type takes the
highest impact of the whole change.

## Branches

- `develop` is the working branch. Every change lands there first.
- `main` is the released branch and is deployed.
- The bot shows the plain version on `main` and the same version with `-beta`
  on `develop` and in local checkouts. See `bot/src/lib/core/version.js`.

## Flow

1. Commit to `develop` with a Conventional Commit message.
2. Release Please opens or updates a pull request named
   `chore(release): <version>` on `develop`.
3. Merge that pull request. Release Please then creates the tag `v<version>`
   and the GitHub release.
4. Open a pull request from `develop` to `main` and merge it with a merge
   commit. `main` takes no direct pushes.
5. Deploy `main` with the `deploy` skill.

## The 1.0.0 bootstrap

1.0.0 is the base of this repository. Its version files were set once by hand
and the commit is tagged `v1.0.0`. Release Please uses that tag as its starting
point. Do not repeat this step: from 1.0.0 on, only Release Please changes the
version.

## Synchronizing Fable Connect

After a Fable release, run `npm run sync-versions` in `fableconnect/dashboard`
and commit the result as `chore(connect): sync bot versions`. That keeps the
offline fallback in `bot.json` on the same version as the bot.
