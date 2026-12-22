# Releasing

## Before the first release

Do not push a `v*` tag until all of these are done.

- [ ] **A public repository.** `repository`, `homepage` and `bugs` in both `package.json` files and the links in the package READMEs point to `github.com/Enterlapps/periscat-js`, which is private for now: those links do not work for anyone outside it, and npm does not generate provenance from a private repository, so `release.yml` (which publishes with `--provenance`) would fail. Make it public before tagging, and set the same repository in the npm trusted publisher below. npm requires `repository.url` to match the GitHub repository exactly.
- [ ] **One green CI run on Linux.** All development so far happened on Windows. Push to the repository and get one passing run of `ci.yml` (install, build, typecheck, tests, Playwright, size, docs, package check, Node 20 smoke test) before tagging.
- [ ] **Protect the `npm` environment** (below).
- [ ] **Publish the first version by hand and set up trusted publishing** (below).
- [ ] **Turn on private vulnerability reporting** (Settings, Code security, "Private vulnerability reporting"). `SECURITY.md` tells people to use it.

### Protect the `npm` environment

In the repository, go to Settings, Environments, and create an environment named `npm`. Under "Required reviewers" add the people who may approve a publish. If the environment does not exist when `release.yml` runs, GitHub creates it with no protection and the publish job starts without anyone approving it.

### First publish and trusted publishing

Confirmed in npm's documentation (docs.npmjs.com/trusted-publishers and docs.npmjs.com/cli/v11/commands/npm-trust, read on 2026-12-19):

- A trusted publisher is configured on an existing package: in the package settings on npmjs.com, or with `npm trust github <package> --file release.yml --repo <owner>/<repo> --env npm` (npm 11.15.0 or later, two-factor authentication enabled on the account). The `npm trust` page says: "The package you're configuring must already exist on the npm registry."
- The settings take the GitHub user or organization, the repository, the workflow file name with its extension (`release.yml`, not a path) and, optionally, the environment name. A new configuration must complete a first successful publish within 2 days or it expires.
- Publishing through it needs npm 11.5.1 or later; `release.yml` checks this.

So neither `@periscat/web` nor `@periscat/node` can have a trusted publisher before it exists, and the first version of each has to be published once without it:

1. From a clean checkout of the release commit, on a machine of a maintainer who is a member of the `@periscat` npm scope and has two-factor authentication on, pack both packages, check those tarballs and publish exactly them (`release/` must not exist before; the version here is 0.1.0):

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   mkdir release
   npm pack ./packages/web --ignore-scripts --pack-destination release
   npm pack ./packages/node --ignore-scripts --pack-destination release
   node scripts/check-package.mjs release
   npm publish ./release/periscat-web-0.1.0.tgz --access public
   npm publish ./release/periscat-node-0.1.0.tgz --access public
   ```

   Do not publish if the check fails. Keep the `./`: without it npm reads `release/...` as a GitHub repository. Answer the two-factor prompt. This version has no provenance, because provenance is only generated from the CI workflow.
2. Wait until the next version is ready to be tagged. npm's documentation says: "A newly created trusted publisher configuration must complete its first successful publish within 2 days", and after that it "expires and can no longer be used or edited" (docs.npmjs.com/trusted-publishers, read on 2026-12-21).
3. Then, in each package's settings (or with `npm trust github`), add the trusted publisher: GitHub Actions, the real repository, workflow `release.yml`, environment `npm`. Tag within those 2 days.
4. From that version on, publish only through the workflow.

Not confirmed by npm's documentation: whether npm offers any way to reserve a package name or create a trusted publisher before the first publish (for example through the website). If that exists, it replaces publishing by hand; check the npm documentation or ask npm support before relying on it. The `@periscat` scope itself has to exist and be owned by the maintainers; creating it is outside this repository.

Tag only versions that are not on npm yet: `release.yml` skips a package whose exact version is already there, so a tag for the hand-published version would not complete the first publish through the workflow that the trusted publisher is waiting for.

## Each release

1. Set the same version in `packages/web/package.json` and `packages/node/package.json`, and update `CHANGELOG.md`.
2. Tag the commit as `v` plus the version (for example `v0.1.0`) and push the tag.
3. The workflow checks that the tag matches both versions and runs the same checks as CI. A job without publish rights then builds, packs both packages into `release/` and runs `node scripts/check-package.mjs release`, which checks those exact tarballs; they are what gets uploaded. The publish job waits for approval of the `npm` environment, checks out `scripts/` from the tag, downloads the tarballs and publishes them with `scripts/publish-release.sh`; it installs no dependencies and runs nothing that came from the build job. The download must hold exactly `periscat-web-<version>.tgz` and `periscat-node-<version>.tgz`, and the `package.json` inside each must name that package at the tag's version: anything else fails the job before anything is published.
4. Both packages are published with provenance, one at a time through `scripts/publish-if-new.sh`, which gives npm the tarball as a `./` path (npm reads `release/x.tgz` without it as a GitHub repository). If the workflow stops half-way, re-run it: a package whose exact version is already on npm is skipped, and a registry error other than "not found" stops the release.
