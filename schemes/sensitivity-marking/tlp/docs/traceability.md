# Traceability Matrix

## Concepts
| Concept ID | Name | Source | Reference |
|------------|------|--------|-----------|
| TLP_RED | TLP:RED | FIRST.org TLP v2.0 | Section "TLP:RED": named recipients only |
| TLP_AMBER_STRICT | TLP:AMBER+STRICT | FIRST.org TLP v2.0 | Section "TLP:AMBER+STRICT": organization only |
| TLP_AMBER | TLP:AMBER | FIRST.org TLP v2.0 | Section "TLP:AMBER": limited disclosure |
| TLP_GREEN | TLP:GREEN | FIRST.org TLP v2.0 | Section "TLP:GREEN": community |
| TLP_CLEAR | TLP:CLEAR | FIRST.org TLP v2.0 | Section "TLP:CLEAR": unlimited |

## Categories
| Category ID | Label | Source | Reference |
|----------|-------|--------|-----------|
| tlp_level | TLP Level | FIRST.org TLP v2.0 | Five-level sharing protocol |

## Key Constraints
| Constraint | Description | Source | Reference |
|--------------|-------------|--------|-----------|
| `single: true` on `tlp_level` | A marking carries one TLP label | FIRST.org TLP v2.0 | TLP Definitions |
