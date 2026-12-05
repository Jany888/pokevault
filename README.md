# PokeVault

A self-hosted Pokémon card collection app for **Collections, Binders, Decks,
custom variants and card values**. One administrator manages the collection;
guests can browse the content you publish. Built with React, FastAPI and SQLite.

## Build and run

Requires **Docker with Compose v2** (Docker Desktop: use Linux containers).
Run the following from the repository root:

1. Copy [build/.env.example](build/.env.example) to `.env` **only if you do not
   already have one**. Keep existing configuration and data. For a fresh install,
   leave `ADMIN_PASSWORD` blank to choose your password in the first-run browser setup.
2. Build the application and start it:

   ```sh
   docker compose -f docker-compose.yml -f build/docker-compose.build.yml up -d --build
   ```

3. Open **<http://localhost:3000>** (or your configured `FRONTEND_PORT`).

After the first build, start the installed image with `docker compose up -d`.
Re-run the build command after source updates. Stop without deleting data using
`docker compose stop`. Docker builds the frontend and installs backend dependencies;
you do not need Node.js or Python on the host for this workflow.

Existing database? Read the [installation and upgrade notes](build/README.md)
before rebuilding against it. Keep the database, uploads and private environment
configuration out of Git.

## A look inside

Screenshots are captured from the actual UI components with **demo data**, using
the default style and administrator view.

### Home

![PokeVault Home: portfolio totals and navigation tiles for Collections, Binders, Decks and more](build/docs/images/homepage.png)

| Binders | Settings |
| --- | --- |
| ![Binder overview with progress, values and visibility controls](build/docs/images/binders.png) | ![Settings with theme choices and appearance controls](build/docs/images/settings.png) |

For interactive pages, controls, card states and admin/guest comparison,
download [the self-contained UI reference](build/docs/design-reference.html)
and open it locally in a browser. Use **Pages & flows** or **Card windows**;
demo changes reset on reload.

## More information

- [Detailed setup, maintenance and troubleshooting](build/README.md)
- [Architecture](build/docs/ARCHITECTURE.md) · [UI reference guide](build/docs/DESIGN_REFERENCE.md)
- [Current application version](build/VERSION) · [AI contributor guide](AGENTS.md)

To refresh the README images after a design change, run from the frontend folder:

```sh
npm run docs:screenshots
```

This regenerates the UI reference and replaces the same screenshot files.
See the [screenshot-maintenance skill](.github/skills/readme-screenshots/SKILL.md)
for prerequisites and verification.
