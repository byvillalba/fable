# Deploying Fable

Fable runs on the hosting server as a clone of this repository, in one Node.js
process. Fable Connect is deployed separately and only talks to this bot over
HTTP.

## What the script does

`scripts/deploy.sh` updates the server clone to `origin/main`, installs the
production dependencies and restarts the service. It never touches `bot/data`
or `bot/.env`, so the SQLite database and the tokens on the server stay as they
are.

## Setup once on the server

The setup below matches the current server:

| Item | Value |
| --- | --- |
| Host | `<host>` |
| Deploy user | `deploy` |
| Clone | `/opt/fable` |
| Service | `fable.service`, runs as user `fable` |
| API | `http://127.0.0.1:3000` |

- Node.js 22.5 or newer.
- A clone of `https://github.com/byvillalba/fable.git` at a fixed path, for
  example `/opt/fable`.
- `bot/.env` with the real values. The version channel follows the Git branch
  and `NODE_ENV`: a `main` clone with `NODE_ENV=production` shows the plain
  version, `develop` and local runs show `-beta`. Do not set
  `FABLE_RELEASE_CHANNEL` on the server; the variable is only for a build
  without a `.git` folder.
- A service manager. The script supports a systemd service name
  (`DEPLOY_SERVICE`) or a free restart command (`DEPLOY_RESTART_COMMAND`).

### Deploy user

The deploy user only fetches code and restarts the service. It cannot read
`bot/.env` and cannot write `bot/data`.

1. Create the user `deploy` with a key-only login. No password.
2. Add a read-only deploy key to the repository for
   `/home/deploy/.ssh/github_fable.pub`. The user needs it for `git fetch`.
3. Give the code to `deploy` and keep the runtime state with the service user:

   ```bash
   chown -R deploy:fable /opt/fable
   chown -R fable:fable /opt/fable/bot/data
   chown fable:fable /opt/fable/bot/.env
   chmod 700 /opt/fable/bot/data
   chmod 600 /opt/fable/bot/.env
   ```

4. Allow only the restart, in `/etc/sudoers.d/fable-deploy`:

   ```text
   deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart fable, /usr/bin/systemctl restart fable.service, /usr/bin/systemctl is-active fable, /usr/bin/systemctl is-active fable.service
   ```

5. Check it: `ssh deploy@<host> 'cd /opt/fable && git fetch && sudo systemctl is-active fable'`.

The deploy user keeps an untracked `.npm` folder in `/opt/fable` for the npm
cache. `git reset --hard` does not touch it.

## Setup once on this computer

Copy the template and fill in the values:

```bash
cp bots/Fable/.deploy.env.example bots/Fable/.deploy.env
```

`.deploy.env` is ignored by Git. Never commit it.

| Variable | Meaning |
| --- | --- |
| `DEPLOY_HOST` | Server name or IP address |
| `DEPLOY_USER` | SSH user |
| `DEPLOY_PORT` | SSH port, default `22` |
| `DEPLOY_PATH` | Absolute path of the clone on the server |
| `DEPLOY_BRANCH` | Branch to deploy, default `main` |
| `DEPLOY_SERVICE` | systemd service to restart |
| `DEPLOY_RESTART_COMMAND` | Restart command when there is no systemd service |
| `DEPLOY_SSH_KEY` | SSH key for the deploy user, default: the normal ssh key of this computer |
| `DEPLOY_HEALTH_URL` | API health URL on the server, default `http://127.0.0.1:3000/api/health` |

## Deploy

```bash
bash bots/Fable/scripts/deploy.sh
```

The script checks three things before it changes the server:

1. The working tree is clean and the local `main` equals `origin/main`.
2. The server reports `ready: true`.
3. The health response carries the version from `version.txt` without `-beta`.

## Rollback

The previous commit stays in the server clone:

```bash
ssh <user>@<host> "cd <path> && git reset --hard <previous-sha> && cd bot && npm ci --omit=dev"
```

Then restart the service. The database is not part of the checkout and is not
changed by a rollback.

## Not covered

The script does not change the Discord application, the slash commands or the
Fable Connect connection. Run `npm run deploy` in `bots/Fable/bot` after a
command change, and check the Fable Connect connection in the dashboard after a
server move.
