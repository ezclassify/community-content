# Community Schemes Changelog

All notable changes to the community scheme catalog are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0-rc.0]

`@ezclassify/schemes` is the open catalog of marking schemes for EzClassify,
licensed under Apache-2.0. Each scheme is a YAML document you can read, copy and
edit. The catalog contains:

- Traffic Light Protocol (TLP) 2.0.
- Common Vulnerability Scoring System (CVSS) 3.1 and 4.0, with crosswalks between
  the two.
- Cedar Valley, a fictional school district whose schemes, guides and access
  policies are worked examples for writing your own.

```sh
npm install @ezclassify/schemes@1.0.0-rc.0
```

To run a scheme, put its files in the content folder of an EzClassify Runtime.

Documentation:
[Authoring schemes](https://ezclassify.com/docs/authoring-schemes) ·
[Content folder](https://ezclassify.com/docs/deploy-docker#content-folder)

Things to know:

- The package holds content and no engine. Running a scheme needs an EzClassify
  Runtime.
- The full CAPCO and CUI schemes are licensed content and are not in this package.

## [1.0.0]

The first official release of the community scheme catalog, published as
`@ezclassify/schemes`. Open-source marking schemes for EzClassify under
Apache-2.0: three drawn from public standards, the Traffic Light Protocol
(`tlp`), CVSS v3.1 (`cvss`), and CVSS v4.0 (`cvss-v4`), and three fictional
Cedar Valley teaching schemes (`cedar-valley-protection`,
`cedar-valley-handling`, and `cedar-valley`) with their guides and access
policies. The package ships the authored YAML of each scheme as a string
export. Every scheme carries
test suites in the `schemes.ezclassify.com/v1` suite format, compiled under
`dist/test-suites/`.
