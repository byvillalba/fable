<p align="center">
  <img src=".github/assets/fable-banner.webp" alt="Fable" width="620">
</p>

<p align="center">
  A modular Discord bot for moderation, onboarding and server automation.
</p>

<p align="center">
  <a href="https://discord.gg/TgGqtKQpqQ"><img src="https://img.shields.io/badge/Discord-Support%20Server-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
  <a href="https://github.com/byvillalba/fable/releases"><img src="https://img.shields.io/github/v/release/byvillalba/fable?label=release&color=6D4AFF" alt="Release"></a>
  <img src="https://img.shields.io/badge/discord.js-14-5865F2?logo=discord&logoColor=white" alt="discord.js 14">
  <img src="https://img.shields.io/badge/node-%3E%3D22.5-339933?logo=node.js&logoColor=white" alt="Node.js 22.5 or newer">
  <img src="https://img.shields.io/badge/license-Apache%202.0-6D4AFF" alt="Apache License 2.0">
</p>

<p align="center">
  <a href="#what-fable-is">Overview</a> •
  <a href="#features-overview">Features</a> •
  <a href="#installation-and-hosting">Installation</a> •
  <a href="#fable-connect">Fable Connect</a> •
  <a href="https://docs.fableconnect.app">Documentation</a> •
  <a href="#about-the-developer">Dev</a> •
  <a href="#license">License</a>
</p>

## What Fable is

Fable is an open-source, feature-rich Discord bot for servers that want
structure without a pile of commands. It welcomes new members, tracks who
invited them, gives join roles, moderates, protects against spam, manages
temporary voice channels and keeps channels tidy. Every module is built for a
real server, not for a demo, so the daily work gets shorter.

Your server should also look the way you plan it. The message builder lets you
create and send anything you want: Components V2 layouts and classic embeds,
with buttons, dropdowns and custom button actions. You decide how your server
looks, not the bot.

Most modules are configured in the **Fable Connect** web dashboard. Some of them
can also be changed directly in Discord with the `/setup` command, so a small
change does not need a browser.

## Features Overview

Fable offers a complete set of tools for Discord server management and
community engagement.

### Moderation & Administration

- **Moderation Commands** – Ban, kick, timeout and warn, with a log channel
- **Report System** – Members report someone to the team
- **Message Cleanup** – Deletes up to 100 messages at once

### Security

- **Spam Protection** – Catches spam bots and spam waves
- **Free Candy for Spammers** – A trap channel that only catches bots

### Welcome System

- **Welcome Messages** – Direct message and channel message
- **Invite Log and Stats** – Who invited each member, plus leaderboards

### Roles & Team

- **Join Roles** – Automatic roles for new members
- **Role Panels** – Menus with up to 25 roles
- **Applications** – Team applications, reviewed in the dashboard
- **Team Page** – Categories, tiers and tenure on one page
- **Team Monitoring** – Review of junior team actions

### Utility Tools

- **Message Builder** – Buttons, dropdowns and timed messages
- **Mention Reaction** – Adds a chosen emoji when someone mentions Fable
- **Publishing** – Reusable templates with variables, filled in and sent from the dashboard or the team channel
- **Custom Button Actions** – Buttons that send a message, give a role or open a form
- **Temporary Voice Channels** – Members create their own channel
- **Dynamic Slow Mode** – Slow mode follows real activity
- **Auto Delete** – Keeps one channel empty for commands
- **Sticky Messages** – Keeps one message at the bottom of a channel, built in the dashboard or copied from a message link

## Installation and hosting

You need [Node.js](https://nodejs.org/) **22.5 or newer** and a Discord
application. The full guide is in the
[docs](https://docs.fableconnect.app).

1. **Create the bot**

   Open the [Discord Developer Portal](https://discord.com/developers/applications),
   choose *New Application*, then *Bot → Reset Token* and copy the token. Under
   *Bot → Privileged Gateway Intents*, turn on **Message Content Intent**.
   Step by step: [Create a Discord app](https://docs.fableconnect.app/discord-app).

2. **Invite it to your server**

   Pick the `bot` and `applications.commands` scopes. Give it Manage Server,
   Manage Roles, Manage Channels, Manage Messages and Moderate Members.
   Administrator also works, if you prefer. The details are in
   [Permissions](https://docs.fableconnect.app/fable/permissions).

3. **Download and install**

   ```bash
   git clone https://github.com/byvillalba/fable.git
   cd fable/bot
   npm install
   ```

4. **Fill in the settings**

   ```bash
   cp .env.example .env
   ```

   Two values are required: `DISCORD_TOKEN` and `DISCORD_CLIENT_ID`. Everything
   else is optional and explained in `.env.example`.

5. **Register the commands**

   ```bash
   npm run deploy
   ```

   Run this again after every change to a command.

6. **Start**

   ```bash
   npm start
   ```

   The bot connects to Discord and serves its API on
   `http://127.0.0.1:3000`. All data stays in `bot/data/fable.sqlite`.

To keep it running, use a service manager such as systemd. The guide with the
deploy user, the rights and the update script is in
[Host on a server](https://docs.fableconnect.app/fable/host) and in
[docs/deployment.md](docs/deployment.md).

## Fable Connect

**Fable Connect** is the dashboard for Fable. It is where you set up welcome and
invite messages, join roles, moderation, spam protection, voice channels, slow
mode, auto delete, the message builder, role menus, applications, the team page
and monitoring. It also shows the activity and moderation stats of every server
you manage.

- One Discord login for every server you manage.
- The bot and the dashboard connect by themselves, so there is no API key to
  copy.
- Available at [dashboard.fableconnect.app](https://dashboard.fableconnect.app).

Fable runs without it, but then only the modules in `/setup` can be configured:
join roles, spam protection, moderation, Free Candy, voice channels, auto
slowmode and auto delete. `/report` needs a report channel, and that is set in
the dashboard.

## Useful Links

<p align="center">
  <a href="https://fableconnect.app"><img src=".github/assets/badges/homepage.png" alt="Homepage" height="40"></a>
  <a href="https://docs.fableconnect.app"><img src=".github/assets/badges/docs.png" alt="Documentation" height="40"></a>
  <a href="https://dashboard.fableconnect.app"><img src=".github/assets/badges/dashboard.png" alt="Dashboard" height="40"></a>
  <a href="https://discord.gg/TgGqtKQpqQ"><img src=".github/assets/badges/support.png" alt="Support server" height="40"></a>
</p>

## About the developer

<p align="center">
  <strong>Designed and built by Ángel Villalba.</strong>
</p>

I build Fable and the Fable Connect dashboard myself, and I keep both free for
every server. My goal is simple: a small server should have the same tools as a
big community server, without a pile of commands and without a paid plan. Your
data stays yours, on your own machine, and every module can be switched off
again.

I would be glad about any kind of support: a star, a bug report, a clear idea
for a missing feature, or a message in the support server. Every report helps
me make the next version better.

<p align="center">
  <a href="https://github.com/byvillalba"><img src=".github/assets/badges/github.png" alt="GitHub" height="20"></a>
  <a href="https://x.com/byvillalbadev"><img src=".github/assets/badges/x.png" alt="X" height="20"></a>
  <a href="https://discord.gg/TgGqtKQpqQ"><img src=".github/assets/badges/discord.png" alt="Support Server" height="20"></a>
</p>

## Support the project

- ⭐ Star the repository.
- 🐞 Report bugs and ideas as an [issue](https://github.com/byvillalba/fable/issues).
- 💬 Join the [support server](https://discord.gg/TgGqtKQpqQ) and help others.

## License

[Apache License 2.0](LICENSE). You may self-host Fable, change it and share it,
including commercially. You must keep the attribution in
[NOTICE](NOTICE) and [ATTRIBUTION.md](ATTRIBUTION.md), and you may not present
Fable or a fork as your own work or use the Fable name for a modified version.
