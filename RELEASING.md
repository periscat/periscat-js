# Releasing

## First release setup

Do this once, before pushing the first `v*` tag.

1. **Protect the `npm` environment.** In the repository, go to Settings, Environments, and create an environment named `npm`. Under "Required reviewers" add the people who may approve a publish. If the environment does not exist when `release.yml` runs, GitHub creates it with no protection and the publish job starts without anyone approving it.
2. **Set up a trusted publisher on npm for each package** (`@atalvik/web` and `@atalvik/node`). In the package settings on npmjs.com, add a trusted publisher: GitHub Actions, this repository, workflow file `release.yml`, environment `npm`. A package has to exist on npm before it has settings, so the first version of each may need a different one-time setup; see the npm documentation on trusted publishing. No npm token is stored in GitHub.
3. **Turn on private vulnerability reporting** (Settings, Code security, "Private vulnerability reporting"). `SECURITY.md` tells people to use it.

## Each release

1. Set the same version in `packages/web/package.json` and `packages/node/package.json`, and update `CHANGELOG.md`.
2. Tag the commit as `v` plus the version (for example `v0.1.0`) and push the tag.
3. The workflow checks that the tag matches both versions, runs the same checks as CI, and waits for approval of the `npm` environment.
4. After approval it publishes both packages with provenance. If it stops half-way, re-run it: a package whose exact version is already on npm is skipped, and a registry error other than "not found" stops the release.
