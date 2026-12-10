# Command catalog

The public website reads Fable's command list from this repository.

## What to edit

`content/commands.json` holds the descriptions for the website.

Each command needs:

- `name`: the command as members see it, including a subcommand (`/invites top`).
- `group`: one of the ids in `groups`.
- `summary`: the text shown on the website.
- `note` (optional): a short hint shown with the command.

Options and permissions are not written by hand. The catalog reads them from the
slash command builders, so a new option or permission appears after the next
catalog update. A missing description fails the catalog test.

## Update the catalog

After adding or changing a command:

```bash
cd bot
npm run catalog
```

This writes `content/commands.generated.json`. Commit it with the command change.
`npm test` fails when a command has no description or the generated file is out
of date. `npm run deploy` also updates the file.

## How the website reads it

The website build reads `content/commands.generated.json` from this repository.
Locally it uses the workspace copy; a deployed build reads the file from `main`
on GitHub. The site shows a command after the file is pushed to `main` and the
website is rebuilt. Module cards and other page copy stay in the website.
