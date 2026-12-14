# Portable knowledge and local memory

The public checkout carries shared Markdown, the SQLite schema and the rebuild
scripts. Open the numbered knowledge folders to read the documents directly.
The sole bundled agent project is [Brief Desk](../examples/brief-desk-nd/project/README.md).

## Read or update a local copy

```sh
npm start
npm run search -- bootstrap
node scripts/query-memory.mjs stats
```

For a Git installation, receive reviewed changes with `git pull --ff-only` and
rerun `npm start` to refresh the keyword index. To build semantic embeddings,
use `node scripts/bootstrap.mjs prepare --profile local`. For a ZIP installation,
keep using the same installed folder for its private instance pointer.
For an independent fresh copy, extract to a new folder.

## Share a knowledge change

Review the shared Markdown, run `node scripts/validate-memory.mjs`, stage the
intended files and run `node scripts/check-public-distribution.mjs`. Commit to
your branch and open a pull request. The public index is reproducible from this
source. Each installation owns its SQLite database, embeddings, registry, agent
contracts, project directories and credentials. A personal backup must also
preserve that installation’s private data. [Instance storage](instance-isolation.md)
