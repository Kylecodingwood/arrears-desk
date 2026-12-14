# Migrations

Plain `.sql` files, applied in filename order by `npm run db:migrate`
(`scripts/migrate.mjs`). Applied files are never edited; a change is a new file.
A fresh clone gets from an empty database to a working app with one
`npm run db:migrate`.

To start again from an empty database: `dropdb arrears_desk && createdb arrears_desk`.
