# src/domain

Pure business logic: plain values in, plain values out. No pg, next, email,
file system or clock; the current time arrives as a `now: Date` parameter.
Enforced by `scripts/check-rules.mjs` (domain-purity).
