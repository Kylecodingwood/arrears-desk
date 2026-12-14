# src/db

All SQL and transactions live here, always parameterised (`$1, $2`).
Functions return typed rows; they make no business decisions.
Schema changes go in `migrations/` as a new numbered file.
