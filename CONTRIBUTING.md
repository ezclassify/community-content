# Contributing Community Schemes

Thank you for contributing to the EzClassify scheme catalog!

> Contribution terms on this page are pending review by counsel. They describe
> how we take contributions today and are not legal advice.

## Before You Start

1. **Sign off your commits.** This project uses the
   [Developer Certificate of Origin](https://developercertificate.org/) rather
   than a contributor license agreement. Sign off each commit with
   `git commit -s`, which appends a line like
   `Signed-off-by: Jane Doe <jane@example.com>` using your real name. That line
   is your statement that you wrote the contribution or otherwise have the
   right to submit it under this repository's license. Every commit in a pull
   request needs one.

2. **Fork the repository.** All contributions come through pull requests from
   forks. Direct pushes to the official repository are not permitted.

## Working in this repo

```bash
git clone https://github.com/ezclassify/community-content.git
cd community-content
npm install
npm run validate  # schema, folder and test suite checks
npm test          # repository specs
npm run build     # validate, then build the package
```

Every command above runs on a clean clone with no EzClassify license, no
credentials, and no engine. They are the same commands CI runs.

The source of truth is the scheme folder. Each definition lives flat at
`scheme-folder/schemes/<id>@<version>.yaml`, with a
[`scheme-folder/scheme-folder.yaml`](scheme-folder/scheme-folder.yaml) manifest indexing it and its test suites
beside it in [`scheme-folder/test-suites/`](scheme-folder/test-suites/). Each scheme's docs and
citations live under `schemes/<family>/<id>/`.

| Action          | Command                 | What it does                                                                                                                                                                                                                                                                                                    |
| --------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Validate        | `npm run validate`      | Checks every definition against its published JSON Schema with `@ezclassify/validator`, checks the manifest against the files on disk, and checks every test suite against the published suite schema and against the definitions this folder holds. Shape and bookkeeping only: nothing here evaluates a rule. |
| Format manifest | `npm run fmt`           | Rewrites [`scheme-folder/scheme-folder.yaml`](scheme-folder/scheme-folder.yaml) to index every definition on disk, and renames files to `<id>@<version>.yaml`. Run it after adding or renaming a scheme.                                                                                                        |
| Build           | `npm run build`         | Runs `validate`, compiles every test suite to `dist/test-suites/`, and builds the YAML string exports under `dist/lib/`. That `dist/` is what ships in the `@ezclassify/schemes` npm package.                                                                                                             |
| Test            | `npm test`              | Runs Vitest across the repository specs (`npm run test:verbose` for serial verbose).                                                                                                                                                                                                                            |
| Test suites     | `npm run test:behavior` | Sends every test suite and the definitions it composes to an EzClassify authoring runtime and reports the runtime's verdicts. Maintainer CI runs it on a private runtime; see below.                                                                                                                            |
| Clean           | `npm run clean`         | Remove build/test artifacts (`:cache` cache-only, `:deep` everything).                                                                                                                                                                                                                                          |

## Generated references

Run `npm run docs` to generate the public package reference at
`docs/api/index.html`, or `npm run docs:source` for source modules and scripts at
`docs/source/index.html`. See [the API guide](docs/API.md) for content contracts
and reference coverage. Both commands use pinned npm tools and leave generated
HTML untracked.

## The two kinds of test, and which one CI runs

**Shape and bookkeeping.** `npm run validate` and `npm test` answer whether a
document is well-formed, says what you meant it to say, is indexed correctly,
and has suites that compose real artifacts. These need no engine, so they run
on every pull request, including pull requests from forks, and they are
required to pass.

**Behavior.** How a marking parses, renders, aggregates, or trips a rule is a
question only the engine answers. Those expectations live as test suites in
[`scheme-folder/test-suites/`](scheme-folder/test-suites/), and an EzClassify
authoring runtime runs them. `npm run test:behavior` reads each suite, sends the
scheme, guides, access policy and crosswalks it composes (with their layers) to
the runtime, and runs the suite on the result:

```bash
# An authoring runtime that is already running:
EZCLASSIFY_AUTHORING_URL=http://127.0.0.1:3000 npm run test:behavior

# Or the stage.json that the runtime repository's `stage` tool printed; the lane
# starts the runtime it plans and stops it afterward:
EZCLASSIFY_STAGE_PLAN=/path/to/stage/stage.json npm run test:behavior -- --report ./test-results/schemes.json
```

The same run validates every example marking the repository's Markdown pages and
definitions show, so a reader can paste any of them and get a valid result. It
finds them by the text the scheme opens its markings with, such as `TLP:`. Put
an invalid marking in a test suite, where the case says what is wrong with it.

Every suite in the folder runs. A suite the runtime refuses to read, compose or
run counts as a failure, and so does a run in which no case passes.

This lane runs in maintainer CI on a private authoring runtime, which is not on
npm. The lane fails when no runtime is configured or reachable. As a
contributor, run `npm run validate` and `npm test`; neither needs a runtime.

### Getting a behavioral run

You can author schemes and canonical test suites, run the public checks above,
and open a draft PR without any EzClassify license. Ask a maintainer for a
behavioral run of your contribution.

Maintainer-assisted behavioral testing is in pilot. Hosted runs are not yet
available; confirm availability with a maintainer before relying on a requested
run. The intended workflow is:

1. A maintainer reviews the public contribution and approves its exact current
   head SHA.
2. A fixed private runner evaluates only the approved declarative data. It
   does not execute your scripts, workflows or dependency installation, and
   does not distribute the engine or a license.
3. The maintainer downloads the full canonical JSON report and approval receipt,
   checks that the PR still has the approved head, and posts both to the PR.
   The receipt identifies the commit and engine build; private artifact links
   alone are not usable by contributors.
4. A changed head requires another review and run. An earlier report remains
   evidence for its recorded commit only.

This pilot accepts public contributions to this repository, with self-contained
YAML definitions and suites. Do not submit private material or licensed vendor content without the rights to make
it public.

CI in this public repository runs the independent schema, tooling and package
checks. A green public CI run does not claim that engine behavior was tested;
the full report records an actual behavioral run separately. No case is
reported as passed merely because the engine was unavailable.

## Writing a test suite

A test suite is one YAML file in [`scheme-folder/test-suites/`](scheme-folder/test-suites/), named
`<id>@<version>.yaml` for the suite it holds. It names the exact definitions it
runs against in `composition`, and each case states an operation, its input,
and the assertions the result must satisfy:

```yaml
testSuite:
    apiVersion: schemes.ezclassify.com/v1
    id: tlp-tests
    version: 1.0.0
    composition:
        scheme:
            id: tlp
            version: 2.0.0
    cases:
        - id: red-round-trip
          description: The canonical form parses and renders back unchanged.
          operation: process
          input:
              marking: 'TLP:RED'
          assertions:
              - { path: [valid], matcher: equals, value: true }
              - { path: [rendered], matcher: equals, value: 'TLP:RED' }
              - path: [assertions]
                matcher: contains
                value: { conceptId: TLP_RED, categoryId: tlp_level }
```

Studio exports and imports the same document, so a suite written here and a
suite written in Studio are interchangeable.

What `npm run validate` and the authoring runtime both hold a suite to:

- The file holds one document under a single `testSuite:` key, and it satisfies
  the published suite schema in `@ezclassify/schemas`.
- `id` and `version` match the file name. Case ids are unique within the suite.
- The composition names exact versions of definitions this folder holds: a
  `scheme`, plus `guides`, an `access` policy or `crosswalks` when the cases
  need them.
- Every scheme version in the folder is the scheme of at least one suite, and
  every crosswalk in the folder runs in at least one suite.
- An assertion reads one value at an exact `path` into the operation's result
  and compares it with `equals`, `notEquals`, `contains`, `excludes`, `exists`
  or `absent`. Array indices are path segments. For example,
  `[errors, '0', kind]` reads the first error's kind.
  There is no scripting and no snapshot.
- Assert on concept IDs and error kinds. If a rule or requirement caused the
  error, check its `ruleId`. An error's `id` is local to the result.

Operations available to a case: `process`, `validate`, `explain`, `aggregate`,
`render`, `suggest`, `suggestForCategories`, `schemeScan`, `guideScan`,
`guideEvaluate`, `checkAccess`, `auditDocument` and
`translate`. A guide, access or crosswalk operation needs that policy in the
composition. The suites in
[`scheme-folder/test-suites/`](scheme-folder/test-suites/) are the best worked examples;
`tlp-tests@1.0.0.yaml` is a compact one to crib from.

## Submitting a New Scheme

1. Fork the repository and create a branch: `git checkout -b scheme/my-scheme`
2. Add the definition to the scheme folder: `scheme-folder/schemes/my-scheme@1.0.0.yaml`
   (the file name must be `<id>@<version>.yaml`, matching the in-file `id` and `version`).
3. Add at least one test suite whose composition names the scheme, for example
   `scheme-folder/test-suites/my-scheme-tests@1.0.0.yaml`. A scheme with no suite fails
   validation: shipping a marking system with no stated expected behavior is
   not something this catalog does.
4. Run `npm run fmt` to refresh the manifest.
5. Add the scheme's docs under `schemes/<family>/my-scheme/`:
    - `README.md`: scheme description, stats, example marking, and a source
      citation. Required.
    - `docs/`: optional supporting notes. `sources.md` for the full citation and
      `traceability.md` mapping each concept to its section of the source are
      both encouraged for standards-heavy schemes. [TLP](schemes/sensitivity-marking/tlp/)
      shows the full layout.
6. Run `npm run validate && npm test && npm run build`.
7. Open a pull request.

## Scheme Quality Checklist

- [ ] Scheme passes schema validation (`npm run validate`)
- [ ] All concepts have `views.default` set
- [ ] Parse rules cover every concept the scheme expects to accept
- [ ] At least one test suite, covering parse, render, and aggregation
      where the scheme supports them
- [ ] Suites check concept IDs, error kinds and applicable rule or requirement IDs
- [ ] README.md with description, source citation, and example
- [ ] Vocabulary: use "scheme" in ids, file names, descriptions, and docs

## Scheme YAML Structure

Wrap each scheme in a top-level `scheme:` key. List the categories the marking
needs under `requirements:`, define the vocabulary under `data:` and describe
how to write the marking under `render:`.

This scheme requires exactly one level. `establishes: marking` makes the level
necessary even for an empty marking and for each input to an aggregate.
`single: true` limits the category to one value. A marking with two levels gets
one error that names both and proposes removing either one, so do not add an
`exclusive` rule for the same values.

```yaml
scheme:
    id: my-scheme # unique, lowercase, hyphenated
    version: 1.0.0
    name: Example Handling Levels
    description: A two-level scheme for marking reports in a training exercise.
    requirements:
        - id: level-required
          all_of: [level]
          establishes: marking
    data:
        categories:
            - id: level
              label: Level
              single: true
              rollup: max
              position: 0
        concepts:
            - id: LOW
              name: Low
              views:
                  default: LOW
              categories:
                  - level
              position: 0
              rank: 0
            - id: HIGH
              name: High
              views:
                  default: HIGH
              categories:
                  - level
              position: 1
              rank: 1
    render:
        default: default
        formats:
            - id: default
              view: default
              surface: default
              mode: inline
              fields:
                  - category: level
                    separator: ''
    default_scope: default
    scopes:
        - id: default
          label: Default
```

Processing an empty string produces an error with `kind: required-category`,
`ruleId: level-required` and `categoryId: level`. Aggregating `LOW` and `HIGH`
produces `HIGH` because `rollup: max` takes the higher rank.

Use the optional `rules:` section for rules such as inference and exclusion.
`parse:` can supply `recognizers` and `normalize`. Each concept may also carry a
`definition` and `guidance`. Separators belong to a format
and to its fields, never to `parse:`. The schemes already in this repo are
the best worked examples. `tlp` is a compact one to crib from.

## Tests

Repository specs use **Vitest** (not Jest). Use `vi.fn()`, never `jest.fn()`.
They cover this repository's own concerns: document shape, packaging, exports,
notices, and the folder tooling. Scheme behavior belongs in a declarative
suite, not in a spec file.

## License

By contributing, you agree that your contributions are licensed under the
Apache License 2.0, the license this repository carries. Your `Signed-off-by`
line is how you say you have the right to submit them on those terms; see the
[Developer Certificate of Origin](https://developercertificate.org/).

## Writing Style

Write docs and README prose in plain, short sentences. Do not use em dashes. Split the thought into two sentences, or use a comma or colon instead. This keeps every scheme's docs in the same house style.

## Questions?

Open an issue on the [central EzClassify tracker](https://github.com/ezclassify/ezclassify/issues/new/choose) and answer
"What are you using?" with "Marking schemes and content".
