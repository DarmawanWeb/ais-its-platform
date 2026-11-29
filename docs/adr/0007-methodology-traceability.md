# ADR-0007: Methodology traceability — every formula with its references

- Status: accepted
- Decided: 2026-11-21 (spec 1.1, §17); statuses `implemented` / `not_implemented` and
  `references:verify` with contracts 0.4 (2026-11-22)
- Related: [ADR-0004](0004-domain-split-and-detector-sdk.md), [`METHODOLOGY.md`](../METHODOLOGY.md),
  [`references/`](../references/README.md)

## Context and problem statement

The platform computes regulatory figures (IMO CII attained, required, rating and grade; SEEMP
reductions and costs), safety warnings (pipeline EWS, collision risk) and enforcement signals
(transhipment, dark vessels). The MVP's formulas came from a thesis, partly without sources, and
some constants were hard-coded. Users, reviewers and regulators must be able to see how every
number is produced and from which source; developers must not silently diverge from the documented
method.

## Decision drivers

- Auditability of every formula, constant, threshold and rule.
- One source of truth for documentation, code and UI.
- Automatic detection of drift between the catalog and the code.
- Honesty about values without a verified source.

## Considered options

1. **A methodology document plus a machine-readable catalog shipped in the contracts package,
   `@method` tags in code and a verification script** (chosen).
2. Comments in code only.
3. A separate wiki or documentation site.

## Decision outcome

Chosen option 1:

- [`docs/METHODOLOGY.md`](../METHODOLOGY.md) (Bahasa Indonesia with an English abstract) and the
  catalog `docs/references/methods.json` + `references.json` (more than 120 methods and 160
  references: IMO MEPC resolutions, ship-resistance literature, CPA/TCPA, data licences).
- The catalog ships in `@darmawanweb/ais-its-contracts` (`./references`: `REFERENCES`, `METHODS`,
  lookup helpers), so services and the web app render the same data.
- Every domain function that implements a method carries `@method <id>`, the equation in words,
  units and `@see` references. A method is `implemented` (with `implementedBy` naming the module and
  symbol) or `not_implemented`; `references:verify` fails when an implemented method's module or
  symbol is missing, a tag names an unknown method, or a status is stale.
- Values only from the thesis or from v2 design defaults are flagged `needsCitation` and marked in
  the code (`// SOURCE: thesis — needs citation`).
- Services expose their methods (`GET /api/v2/<prefix>/methodology`; detector services also
  `GET …/detectors` with the active thresholds); CII/SEEMP responses carry `methodIds`, detector
  events and alerts a `methodId`; the web app has a "Methodology & References" page and "ⓘ Source"
  popovers next to computed figures.
- Formulas ported from the MVP keep numerical parity, proven by golden tests; intentional changes are
  listed in spec §15.

### Consequences

- Good: every figure in the UI links to its formula and sources; reviewers can audit the thesis
  values that still need citations.
- Good: catalog/code drift fails verification instead of being discovered later.
- Bad: maintenance overhead — a new or changed formula touches code, catalog, methodology text and
  a contracts release.
- Bad: regulatory texts were verified through extracts, not verbatim; they must be re-verified
  before regulatory use (stated in the methodology).

## Pros and cons of the other options

- **Code comments**: cheap, but invisible to users and impossible to check centrally.
- **Wiki / docs site**: readable, but drifts from the code and cannot feed the UI.
