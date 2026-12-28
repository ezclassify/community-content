# Community Schemes Changelog

All notable changes to the community scheme catalog are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0-rc.1]

Release candidate of `@ezclassify/schemes`: TLP, CVSS v3.1, CVSS v4.0 and the
fictional Cedar Valley teaching schemes, with their test suites.

- In `cedar-valley`, `ALL` sets `expandable: true`, so it is compared as the three
  schools it lists. Combining `ALL` with `OAKWOOD` gives `OAKWOOD`.
- A school written beside `ALL` stays written. Combining `ALL` with a marking that
  names all three schools writes `ALL/OAKWOOD/PINECREST/RIVERSIDE`.
- The rule that supplies the district on nonpublic files uses `add`.
- The rollup pipelines in `cedar-valley` have names, and each Cedar Valley format
  says what it is for.

## [1.0.0-rc.0]

First release candidate of `@ezclassify/schemes`. The compiled community
catalog contains TLP, CVSS v3.1, CVSS v4.0, and the fictional Cedar Valley
teaching schemes with their test suites.

## [1.0.0]

The first public release of the community scheme catalog, published as
`@ezclassify/schemes`. Open-source marking schemes for EzClassify under
Apache-2.0: three drawn from public standards, the Traffic Light Protocol
(`tlp`), CVSS v3.1 (`cvss`), and CVSS v4.0 (`cvss-v4`), and three fictional
Cedar Valley teaching schemes (`cedar-valley-protection`,
`cedar-valley-handling`, and `cedar-valley`) with their guides and access
policies. The package ships the authored YAML of each scheme as a string
export. Every scheme carries
test suites in the `schemes.ezclassify.com/v1` suite format, compiled under
`dist/test-suites/`.
