# Benchmarks

The `*.bench.ts` files here are performance benches, run by the `benchy` CLI.

`benchy --against origin/main` asks whether your working tree is faster than the commit your branch was cut from, with a verdict per bench. Benchy measures from the newest commit your branch shares with the ref you name. Don't name `main`: a local `main` that's behind your branch point makes that commit older, and the verdict then counts the commits in between too. Benchy runs each bench's first variant; `benchy <file> --against origin/main --variant <name>` picks another. Add `--quick` while iterating. `benchy list` shows every bench and its variants without running anything, and `benchy --help` lists the rest.

A claim about phones gets measured on one: run `benchy serve --tls`, ask the user to scan the QR code it prints with the phone, then measure with `--target worker:<id> --hub <url>` (`benchy devices` lists the ids). The `benchy` skill's Phones section has the details.

The `benchy` skill covers writing a bench and reading a verdict.

`benchy.d.ts` holds the tool's API types, and `npm run test:types` checks this folder against them. After updating benchy, run `benchy init` again to refresh them.
