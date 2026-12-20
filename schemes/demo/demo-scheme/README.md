# Marking Guide Demo Scheme

A generic two-category scheme, three levels and two controls, with the marking guides `demo-data-guide` and `comms-guide`. The website marking guide demo scans a sample paragraph with both guides through the `guidebook-demo` Context.

**Source:** [`scheme-folder/schemes/demo-scheme@1.0.0.yaml`](../../../scheme-folder/schemes/demo-scheme@1.0.0.yaml)

## Worked example

> The server uses 10.42.0.1. The station uses 352.4 MHz.

The data guide detects the IP address. Select the radio frequency in the communications guide.
The address calls for `LEVEL-A` and the frequency calls for `LEVEL-B`, so the combined marking is
`LEVEL-B`.

Select a relationship only when the text establishes it.

| Facts | Marking for the facts alone | Additional selection | Marking with the relationship |
| --- | --- | --- | --- |
| Address and facility | `LEVEL-B` | `ip-facility` if the device is at that facility | `LEVEL-C//CTRL-LOC` |
| Frequency and call sign | `LEVEL-B` | `frequency-callsign` if that station uses the frequency | `LEVEL-C//CTRL-TOPO` |
