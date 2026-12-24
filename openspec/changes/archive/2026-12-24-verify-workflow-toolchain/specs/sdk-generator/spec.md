## MODIFIED Requirements

### Requirement: SDK-REQ-004 Publish stable releases

A stable GitHub release by the repository owner SHALL publish the verified package to npm using the dedicated workflow and a short-lived identity. A push, a tag alone, a draft, a prerelease or a manual rehearsal SHALL NOT publish.

#### Scenario: SDK-SCN-006 Validate the release candidate

- **WHEN** the owner releases a stable tag matching the package version on the main branch history
- **THEN** the workflow checks the project and packs the public SDK generator
- **AND** only the publishing job may request an identity token and publish the verified archive

#### Scenario: SDK-SCN-007 Reject invalid or stale releases

- **WHEN** the tag, package identity, target registry or version is invalid, or the release would move latest backwards
- **THEN** the release check fails without publishing
- **AND** a repeated release of an already published version never overwrites it

#### Scenario: SDK-SCN-008 Rehearse the workflow

- **WHEN** the owner runs the workflow manually on main
- **THEN** the same build and packaging checks run in read-only mode
- **AND** the publishing job is skipped

#### Scenario: SDK-SCN-012 Verify workflow dependencies before building

- **WHEN** CI or release verification starts
- **THEN** the verification job checks the action lockfile against upstream references before running the build
- **AND** an incomplete lockfile, a failed check or a warning blocks the build and any subsequent publication

#### Scenario: SDK-SCN-015 Verify the final npm archive

- **WHEN** a release or rehearsal packs the generator from the full checkout
- **THEN** the workflow checks the exact archive before passing its digest to another job
- **AND** only the manifest, README, license, executable, declarations and two runtime templates may appear, each exactly once as a regular file
- **AND** a missing, repeated or unexpected entry blocks the handoff and publication

#### Scenario: SDK-SCN-016 Confirm a public npm release

- **WHEN** npm accepts a new stable release
- **THEN** the confirmation job checks the anonymously downloaded archive against the tested digest and checks that npm lists SLSA provenance for that version
- **AND** missing provenance fails confirmation without attempting to publish again

#### Scenario: SDK-SCN-032 Verify the build tool in CI and release jobs

- **WHEN** either verification job installs mise
- **THEN** both jobs select the same runner, action, exact mise release and SHA-256 digest of the executable
- **AND** an unexpected executable fails verification before project setup
