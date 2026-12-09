# Package and content API

`@ezclassify/schemes` exposes authored YAML strings and compiled behavior suites.
The package has no runtime dependencies. Evaluating markings requires an
EzClassify runtime; importing content does not evaluate it.

## Generate the reference

From this repository, after `npm install`:

```bash
npm run docs
```

Open `docs/api/index.html`. TypeDoc reads [`src/index.ts`](../src/index.ts) and the JSDoc on its
exports. The command fetches pinned TypeDoc and TypeScript tools through npm
when they are not cached. Generated HTML is local build output and is excluded
from the npm tarball. `npm run build` separately generates the distributable
JavaScript, declarations, and behavior suites.

`npm run docs:source` separately generates `docs/source/index.html` from the
maintained package source and ESM maintenance scripts. It includes internal
exports that are not supported package import paths. Tests, build output,
scheme data, and dependency trees are excluded. TypeDoc describes exported
source symbols; it does not evaluate schemes or document shell workflows.

## Authored YAML strings

Every constant has type `string` and preserves the bytes of its authored
`scheme-folder/schemes/<id>@<version>.yaml` document. Each subpath has one named
export; the package root re-exports all six. Both ESM and CommonJS are supported.

| Import subpath | Named export | Authored scheme |
| --- | --- | --- |
| `@ezclassify/schemes/tlp` | `tlpSchemeYaml` | `tlp@2.0.0` |
| `@ezclassify/schemes/cvss` | `cvssSchemeYaml` | `cvss@3.1.0` |
| `@ezclassify/schemes/cvss-v4` | `cvssV4SchemeYaml` | `cvss-v4@4.0.0` |
| `@ezclassify/schemes/cedar-valley` | `cedarValleySchemeYaml` | `cedar-valley@1.0.0` |
| `@ezclassify/schemes/cedar-valley-protection` | `cedarValleyProtectionSchemeYaml` | `cedar-valley-protection@1.0.0` |
| `@ezclassify/schemes/cedar-valley-handling` | `cedarValleyHandlingSchemeYaml` | `cedar-valley-handling@1.0.0` |

```js
import { tlpSchemeYaml } from '@ezclassify/schemes/tlp';

console.log(tlpSchemeYaml.startsWith('scheme:')); // true
```

The Cedar Valley schemes are fictional teaching content, not district policy
or a compliance standard. YAML exports contain schemes only.

## Behavior suites

`@ezclassify/schemes/test-suites.json` resolves to the compiled suite index:

```json
{
  "testSuites": [
    {
      "id": "tlp-tests",
      "version": "1.0.0",
      "testPolicy": { "kind": "scheme", "id": "tlp", "version": "2.0.0" },
      "filename": "tlp-tests@1.0.0.json"
    }
  ]
}
```

The example shows one entry, not the complete inventory. Each `filename` is
relative to the `@ezclassify/schemes/test-suites/` subpath. For example,
`@ezclassify/schemes/test-suites/tlp-tests@1.0.0.json` contains
`{ "testSuite": { ... } }`.

`testPolicy` identifies the suite's access policy when present, otherwise its
first guide, otherwise its scheme. A suite whose composition runs crosswalks
tests those crosswalks rather than a policy, so its entry has no `testPolicy`. It uses the suite's own composition. The
compiled suite preserves its authored content; bundling does not execute
cases.

`npm run validate` checks schema and folder consistency. A maintainer executes
the behavior assertions against the engine.
See [CONTRIBUTING.md](../CONTRIBUTING.md) for suite authoring.
