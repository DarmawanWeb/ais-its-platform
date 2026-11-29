# ADR-0001: Multi-repo with a central repository and submodules

- Status: accepted
- Decided: 2026-11-20 (spec 1.0, §1, §16)
- Related: [ADR-0004](0004-domain-split-and-detector-sdk.md), [ARCHITECTURE — Deployment](../ARCHITECTURE.md#deployment)

## Context and problem statement

The MVP consisted of three repositories: an umbrella (`ais-its-cii-seemp`), an Express API
(`ais-its-cii-seemp-be`) and a React frontend (`ais-its-cii-seemp-fe`). v2 has nine backend services
(ten processes), two shared libraries, a web app, infrastructure, end-to-end tests, a migration tool
and a service template. Each service has its own release cadence, container image, CI pipeline and
CHANGELOG, yet developers need to run, test and document the whole platform from one checkout.
How should the code be organized?

## Decision drivers

- Independent versioning and release of each deployable (`ghcr.io/darmawanweb/<repository>`).
- One clone must give a working platform without registry credentials.
- Keep the visible history MVP → v2.
- Shared contracts must be versioned and consumable by repositories built on their own.

## Considered options

1. **Multi-repo with a central repository and git submodules** (chosen).
2. A single monorepo (pnpm/turbo or nx) holding everything.
3. Independent repositories without a central one.
4. Central repository with git subtrees.

## Decision outcome

Chosen option 1:

- One repository per deployable (`ais-its-auth-service`, `ais-its-pipeline`, …, `ais-its-web`,
  `ais-its-mvp-api`) and one library mono-repo `ais-its-contracts` publishing
  `@darmawanweb/ais-its-contracts` and `@darmawanweb/ais-its-nest` to GitHub Packages.
- The central repository `ais-its-platform` holds infrastructure, documentation, the end-to-end
  suite, tools and templates, and mounts every other repository as a **submodule with a relative
  URL** (`../ais-its-auth-service.git`), so SSH and HTTPS clones both work.
- The root is a **pnpm workspace** over the submodules; `pnpm-workspace.yaml` overrides
  `@darmawanweb/*` with `workspace:*`, so a clone installs without a token, while each submodule
  keeps its registry dependency and its own lockfile for standalone builds. Root tasks run through
  turbo (`pnpm build | typecheck | lint | test`), stack mode builds images from the workspace.
- The three MVP repositories were renamed (`ais-its-platform`, `ais-its-web`, `ais-its-mvp-api`) and
  their last MVP state tagged `mvp-final`.

### Consequences

- Good: each service releases on its own (tags `v*`, images, CHANGELOG), with small, fast CI.
- Good: `git clone --recurse-submodules` + `pnpm bootstrap` gives the whole platform; the end-to-end
  suite and the documentation sit next to the infrastructure they test and describe.
- Good: GitHub redirects the old MVP URLs; `mvp-final` marks the MVP baseline.
- Bad: a cross-cutting change is several commits and an ordered release (contracts → kit → services →
  submodule pointers in the central repository).
- Bad: two dependency worlds — the workspace (linked packages) and each repository's standalone
  lockfile (registry packages); a service can pass in one and fail in the other until both are
  updated. Stack images (workspace) differ from the repositories' own images (registry).
- Bad: submodule ergonomics (detached heads, pointer bumps) need discipline; `pnpm bootstrap`
  handles the common steps.

## Pros and cons of the other options

- **Monorepo**: atomic cross-service changes and one lockfile, but one CI for everything, coupled
  release history and loss of the per-repository history continuity from the MVP.
- **Independent repositories only**: maximal autonomy, but no home for infrastructure, docs and
  end-to-end tests, and every developer assembles the platform by hand.
- **Subtrees**: one checkout without submodule commands, but histories mix and pushing changes
  back to the service repositories is manual and error prone.
