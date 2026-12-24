# Changelog

## [1.6.0](https://github.com/coreplanelabs/loglane/compare/v1.5.0...v1.6.0) (2026-12-24)


### Features

* **api:** query a workspace's events with read-only SQL ([#72](https://github.com/coreplanelabs/loglane/issues/72)) ([be0388c](https://github.com/coreplanelabs/loglane/commit/be0388cdb07fe17b62fd00fe27f8e396524de1a1))
* **cli:** report where a self-hosted install stops ([#79](https://github.com/coreplanelabs/loglane/issues/79)) ([4cb5b7f](https://github.com/coreplanelabs/loglane/commit/4cb5b7f420a3760c8b820a3d31d46fb7a91c05d1))
* **site:** add a changelog at loglane.dev/changelog ([#73](https://github.com/coreplanelabs/loglane/issues/73)) ([d2c2e53](https://github.com/coreplanelabs/loglane/commit/d2c2e5345c34799baeb6f3eb0af0942954620aec))
* **site:** show agents observability on the site and in the README ([#78](https://github.com/coreplanelabs/loglane/issues/78)) ([ff022e9](https://github.com/coreplanelabs/loglane/commit/ff022e9c23cedb0d9066aaae4791b65f3ab9e2cf))
* **web:** add a SQL mode to the Explorer ([#74](https://github.com/coreplanelabs/loglane/issues/74)) ([8f9f372](https://github.com/coreplanelabs/loglane/commit/8f9f372bd256414adabcdfc8d9687db3bc56487f))
* **web:** give Status its own page, with a condition builder ([#67](https://github.com/coreplanelabs/loglane/issues/67)) ([689abaf](https://github.com/coreplanelabs/loglane/commit/689abaff1fa56515ca482ac9c06bcfd5cfeef745))
* **web:** read AI frameworks, SDKs and coding agents, with logos ([#77](https://github.com/coreplanelabs/loglane/issues/77)) ([cc97ff3](https://github.com/coreplanelabs/loglane/commit/cc97ff39fd78706063f256961e5f6ce62274ce59))
* **web:** show what AI agents do, cost and get wrong ([#71](https://github.com/coreplanelabs/loglane/issues/71)) ([e56ff51](https://github.com/coreplanelabs/loglane/commit/e56ff51185641e1c60eba5bc277daf4913c2d46c))


### Bug Fixes

* **api:** count rare events that sampling leaves out ([#69](https://github.com/coreplanelabs/loglane/issues/69)) ([452781f](https://github.com/coreplanelabs/loglane/commit/452781f6ae17ee851f27f17b9794841f755a919a))
* **docs:** count docs pages in Plausible ([#70](https://github.com/coreplanelabs/loglane/issues/70)) ([79876b1](https://github.com/coreplanelabs/loglane/commit/79876b119b2b8f9ab518164394faf391a74dfa10))
* **site:** date the changelog's latest entry correctly and add screenshots ([#76](https://github.com/coreplanelabs/loglane/issues/76)) ([eb8540a](https://github.com/coreplanelabs/loglane/commit/eb8540aae25bf543fed3f672fa403b1340ecc3ce))

## [1.5.0](https://github.com/coreplanelabs/loglane/compare/v1.4.0...v1.5.0) (2026-12-24)


### Features

* link to Discord and show GitHub stars ([#63](https://github.com/coreplanelabs/loglane/issues/63)) ([0aa7201](https://github.com/coreplanelabs/loglane/commit/0aa7201cf4516be7314bf3bc4923b191712a5464))

## [1.4.0](https://github.com/coreplanelabs/loglane/compare/v1.3.0...v1.4.0) (2026-12-24)


### Features

* **mcp:** let an agent write what its API key's scopes allow ([#62](https://github.com/coreplanelabs/loglane/issues/62)) ([7d173c2](https://github.com/coreplanelabs/loglane/commit/7d173c268ca85d17deeb018336188c5e8ba8f40b))
* **status:** check HTTP endpoints and open incidents when one fails ([#60](https://github.com/coreplanelabs/loglane/issues/60)) ([aa49c9a](https://github.com/coreplanelabs/loglane/commit/aa49c9a6d29d5e4dc11bd4e295b6109c35ff4cd8))
* **web:** make the service cards quieter ([#55](https://github.com/coreplanelabs/loglane/issues/55)) ([044e64b](https://github.com/coreplanelabs/loglane/commit/044e64b3a16d1702235daa502237fe87042f13ca))

## [1.3.0](https://github.com/coreplanelabs/loglane/compare/v1.2.0...v1.3.0) (2026-12-24)


### Features

* **docs:** serve the docs at loglane.dev/docs ([#53](https://github.com/coreplanelabs/loglane/issues/53)) ([dbc879b](https://github.com/coreplanelabs/loglane/commit/dbc879b9709531b99520343e88b90a60e6072630))
* sign every release and attach its packages and provenance ([#43](https://github.com/coreplanelabs/loglane/issues/43)) ([d69ba1c](https://github.com/coreplanelabs/loglane/commit/d69ba1c4cd2e30dd8816cc7c79517cb14b1b6078))
* **web:** filter by a group from the table under Explorer's charts ([#51](https://github.com/coreplanelabs/loglane/issues/51)) ([b72e959](https://github.com/coreplanelabs/loglane/commit/b72e959cd51a0b2a7e26e5bc4b6267f48145b454))


### Bug Fixes

* name Worker logs by their request and fill the page with the trace diagram ([#52](https://github.com/coreplanelabs/loglane/issues/52)) ([8c1ef2d](https://github.com/coreplanelabs/loglane/commit/8c1ef2d154787b846817ea178abe6f6f939b0ecb))
* **web:** export diagram lines as lines in a PNG ([#54](https://github.com/coreplanelabs/loglane/issues/54)) ([c7fb9c5](https://github.com/coreplanelabs/loglane/commit/c7fb9c571887faa70a875bc814414989b1d5d254))

## [1.2.0](https://github.com/coreplanelabs/loglane/compare/v1.1.0...v1.2.0) (2026-12-24)


### Features

* license Loglane under MIT ([#35](https://github.com/coreplanelabs/loglane/issues/35)) ([28d5815](https://github.com/coreplanelabs/loglane/commit/28d5815cd88e6b51e53970674ebdd4f6ec4cd5b8))

## [1.1.0](https://github.com/coreplanelabs/loglane/compare/v1.0.0...v1.1.0) (2026-12-23)


### Features

* **cli:** publish as loglane too, so bunx loglane install works ([#33](https://github.com/coreplanelabs/loglane/issues/33)) ([011748f](https://github.com/coreplanelabs/loglane/commit/011748f91cc18b2e804e39a7ebd85c68e8466d89))
* **web:** report the app's browser errors to a Sentry DSN ([#29](https://github.com/coreplanelabs/loglane/issues/29)) ([65e37ef](https://github.com/coreplanelabs/loglane/commit/65e37ef6c23cc4a236c8cd7a2763ab287cb6de49))


### Bug Fixes

* **cli:** install Loglane from any folder with one command ([#32](https://github.com/coreplanelabs/loglane/issues/32)) ([22b7c1f](https://github.com/coreplanelabs/loglane/commit/22b7c1ff00febf93f37dd0033d5071be252bb027))

## [1.0.0](https://github.com/coreplanelabs/loglane/compare/v0.1.0...v1.0.0) (2026-12-23)


### Features

* **cli:** publish the CLI to npm as @coreplane/loglane ([#27](https://github.com/coreplanelabs/loglane/issues/27)) ([fe49816](https://github.com/coreplanelabs/loglane/commit/fe49816511aaeb515119e5b1ce5701d0cb30f0d2))
* **web:** set the page in a rounded, inset frame ([#28](https://github.com/coreplanelabs/loglane/issues/28)) ([cb232dc](https://github.com/coreplanelabs/loglane/commit/cb232dc6fefe921e5df18a39eb0ec6b760c659ef))


### Bug Fixes

* **api:** report the released version in the API reference and MCP server ([#25](https://github.com/coreplanelabs/loglane/issues/25)) ([2a3f959](https://github.com/coreplanelabs/loglane/commit/2a3f959cb8de0f32a902ace73789b31f83c6aab8))
* **ingest:** accept Sentry events with impossible times or levels ([#19](https://github.com/coreplanelabs/loglane/issues/19)) ([57635fc](https://github.com/coreplanelabs/loglane/commit/57635fc8f7c7bf7ef9acaa83abd5cdf8b4740f38))
* **site:** give loglane.dev square logo icons ([#22](https://github.com/coreplanelabs/loglane/issues/22)) ([478105f](https://github.com/coreplanelabs/loglane/commit/478105f3992cf3f188f27836c1544b6a7b1eaa3a))


### Miscellaneous Chores

* release 1.0.0 ([#24](https://github.com/coreplanelabs/loglane/issues/24)) ([c7c81ae](https://github.com/coreplanelabs/loglane/commit/c7c81ae7e9695878d905b41eec821b1a2ef90c34))

## 0.1.0 (2026-12-23)


### Features

* add loglane, multi-tenant telemetry on Cloudflare ([#1](https://github.com/coreplanelabs/loglane/issues/1)) ([b3f7048](https://github.com/coreplanelabs/loglane/commit/b3f704824227a4c0d48b855030fac6ab6678d095))
* **cli:** count self-hosted installs anonymously ([#3](https://github.com/coreplanelabs/loglane/issues/3)) ([b7e8985](https://github.com/coreplanelabs/loglane/commit/b7e898584f604e696bcb6f4ae78997e1ff8f1095))
* **ingest:** accept events from the Sentry SDKs ([#5](https://github.com/coreplanelabs/loglane/issues/5)) ([ffbd992](https://github.com/coreplanelabs/loglane/commit/ffbd992b39249ee933efa10d845c5aa1a2d7ae2d))
* **site:** add social cards and say errors work with the Sentry SDKs ([#15](https://github.com/coreplanelabs/loglane/issues/15)) ([d02dd93](https://github.com/coreplanelabs/loglane/commit/d02dd9363fbcc2c8a56048b22af5690fd8bc82d5))
* **site:** link to Discord in the header and README ([#12](https://github.com/coreplanelabs/loglane/issues/12)) ([41cb190](https://github.com/coreplanelabs/loglane/commit/41cb190908f53a5183ba857c34344d225431bcb5))


### Bug Fixes

* clear the CodeQL findings in ingest, ids and host matching ([#18](https://github.com/coreplanelabs/loglane/issues/18)) ([dfb0963](https://github.com/coreplanelabs/loglane/commit/dfb0963b07bda458981c83b16ec2e8ec71cc67e7))
* **deps:** clear known advisories and deploy only the tested head of main ([#14](https://github.com/coreplanelabs/loglane/issues/14)) ([72dd888](https://github.com/coreplanelabs/loglane/commit/72dd88892809ad37c9b3cc69a695765c4e1dce5f))
* keep logs with unreadable timestamps; add property-based tests ([#9](https://github.com/coreplanelabs/loglane/issues/9)) ([c1d0b6b](https://github.com/coreplanelabs/loglane/commit/c1d0b6bd61ed35c265f5ddd210cd4f44892f96ef))
* **site:** fit the homepage on phones ([#4](https://github.com/coreplanelabs/loglane/issues/4)) ([91c08f4](https://github.com/coreplanelabs/loglane/commit/91c08f42a635f69d88d157060bfba69cf8596f51))
