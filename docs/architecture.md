# Architecture

Fable is one Node.js process: it connects to Discord and serves the dashboard API
on the same port. This page shows where the code is and where you change it.

## Layout

```
bot/
├── src/              the code
│   ├── index.js      start: config, database, stores, API, Discord, jobs
│   ├── api.js        re-export for tests and the API
│   ├── deploy-commands.js  registers the slash commands
│   ├── http/         server, session, guild access, gate, errors
│   ├── routes/       route table and one handler file per area
│   ├── dto/          the JSON the dashboard receives
│   ├── lib/          one folder per dashboard area, plus core/ and shared/
│   ├── bot/          client, events, stores, jobs, components
│   ├── commands/     one file per slash command
│   └── messages/     dashboard message composer
├── test/             node:test suites
└── data/             the SQLite file at runtime, never committed
```

## Request flow

```
request -> http/server.js  parse, CORS, static files, errors
        -> routes/match.js which path and method match
        -> routes/index.js the route table
        -> http/gate.js    session, server access, dashboard module
        -> routes/<area>.js the handler
        -> dto/<area>.js   the JSON shape
        -> lib/<area>/     database and Discord
```

A handler returns data instead of writing `res`. It throws
`new HttpError(status, message)` for an error the dashboard should see.

Every entry in `src/routes/index.js` names `module`, `shared`, `ownerOnly` or
`public` for its path. `test/routeTable.test.js` fails when a route forgets it.

## Where to change what

| I want to change... | File |
| --- | --- |
| A dashboard endpoint | `src/routes/<area>.js` and `src/dto/<area>.js` |
| The list of endpoints | `src/routes/index.js` |
| Who may open a server | `src/http/guildAccess.js`, `src/lib/core/dashboardAccess.js` |
| Who is a bot owner | `src/http/owner.js` |
| Sessions and Fable Connect trust | `src/http/session.js`, `src/lib/core/connectTrust.js` |
| Which dashboard area is allowed | `src/http/gate.js`, `src/lib/core/dashboardAccess.js` |
| A Discord event | `src/bot/events/<event>.js`, registered in `src/bot/events/index.js` |
| A new feature | `src/lib/<feature>/` with `index.js` as its surface |
| The stores | `src/bot/stores.js` |
| Background jobs | `src/bot/jobs.js` |
| Buttons, dropdowns, modals | `src/bot/components.js`, `src/lib/actions/index.js` |
| Slash commands | `src/commands/<command>.js` |
| The database schema | `src/lib/core/database/schema.js` |
| Retention after leaving | `src/lib/core/guildRetention.js`, `src/bot/jobs.js` |
| Shared text helpers | `src/lib/shared/text.js` |
| A sentence the bot shows or returns | `messages.js` in that area, or `src/lib/shared/messages.js` when two areas need it |

## Folders in source

`src/lib/` has one folder per dashboard area. `routes/`, `dto/` and `lib/` use the
same name, so one feature is found in one place.

1. Import through the folder surface (`lib/roleSelection/index.js`). Import
   `core/` and `shared/` file by file.
2. `store.js` owns the database and never builds Discord payloads.
3. `render`, `panels` and `review` build payloads and never write to the database.
4. Limits and defaults live in `constants.js`.
5. Anything that two areas need belongs in `core/` or `shared/`.
6. Sentences live in `messages.js` next to the feature, so a wording change
   happens in one file. Only the console output stays where it is printed.
   Repeated sentences that only differ in a permission name or an action are
   built by the helpers in `src/lib/shared/messages.js`: `needPermission`,
   `needPermissions`, `youNeedPermission`, `onlyServerOwner` and `onlyBotOwner`.

## Access

1. `src/http/session.js` reads the `Authorization: Bearer` header.
2. `src/http/guildAccess.js` keeps only servers the bot is in. A guild the user
   does not claim is never revealed.
3. `src/http/gate.js` checks the route flag against the rules of that server.
4. Handlers check owner, support role and moderation again where it matters.

## Runtime

`src/index.js` builds everything once and passes it along:

```
client -> db -> stores -> api -> events -> jobs
```

Every store gets the same database handle. A store never opens the database.

The order of the listeners in `src/bot/events/index.js` is intentional.
`messageCreate` runs after the interaction handlers because a message can be
part of an open application flow.

## Adding a feature

1. Put the Discord side in `src/lib/<feature>/`, export what other layers need
   from its `index.js` and register the store in `src/bot/stores.js`.
2. Add the endpoint to `src/routes/index.js` and the handler in
   `src/routes/<area>.js`.
3. Register the listener in `src/bot/events/<event>.js` and add it to
   `src/bot/events/index.js`.
4. If it stores server data, add it to `src/lib/core/guildRetention.js` and to
   the tests of that area. Server data is deleted 30 days after the bot left.
5. Run `npm test`.

## Comments

Comments explain why, never what. Every module starts with a one-sentence header;
`test/fileHeaders.test.js` enforces it. No `@author`, no dates, no commented-out
code, no TODO without a name.

## Tests

```bash
npm test
```

`node --test` with fake Discord objects and a temporary SQLite file. No network,
no token, no gateway.
