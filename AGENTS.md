# Chain Insights Agent Guide

Chain Insights is a public AML investigation CLI and MCP proxy for blockchain
risk screening and fund-flow tracing. `AGENTS.md` is the one instruction file
for every coding agent. Do not add a `CLAUDE.md`.

## How you work here

- You own the change you make, its docs included. Fix a stale name or a
  duplicated rule you touch, and name each fix in the pull request.
- Finish the whole task. Retry or fix an ordinary error; stop only when the
  task cannot move without the maintainer, and say plainly what you found.
- Ask the maintainer before you publish an npm release, post in public or
  spend money.
- Report the outcome first, in plain words.

## Public Repository Rules

- Keep documentation product-facing and useful to external users.
- Use "Chain Insights Graph" for the graph and risk analysis layer.
- Do not include private repository names, local workspace paths, internal
  planning catalogs, private deployment details, or organization-only workflow
  names in tracked files.
- The same holds for every commit message, pull request, issue and comment:
  anyone can read them. Describe the user-visible change. Never name private
  repositories or their pull requests and branches, internal planning or
  decisions, people's handles, host names, cluster namespaces, environment
  letters or local paths.
- End a commit with the `Co-Authored-By` trailer only, and a pull request
  with the "Generated with Claude Code" line only. Never add a session link.
- A pre-tool check on the maintainers' workstation refuses a commit, pull
  request or issue text that breaks this rule and names the words. Rewrite
  them; do not work around it. Older commits on `main` are not rewritten.
- The first release returns investigation results through the CLI and MCP
  surfaces. Local workspace initialization, serving, and visualization are
  not public commands.

## Development

- Runtime: Node.js 22.12 or newer, TypeScript, npm. CLI entry points:
  `bin/cli.js` and `bin/mcp-proxy.cjs`. Source in `src/`, tests in `tests/`,
  built output in `dist/`.
- **After any `src/` change, run `npm run build` before you try `cia` or
  `bin/cli.js`.** They read `dist/cli.mjs`, never `src/`. `dist/` is ignored by
  git and does not rebuild itself, and neither does `npm test`: without the
  build you run stale code with no error.
- Never run the tests or `cia` against your real home folder: it holds your
  own wallet. Use a throwaway container with an empty home.
- Every test is a unit test: in memory, with committed fixtures. No test asks
  for a server or a chain node, and `ci/lint.sh` refuses one that does.
- A change that needs a new check against a live graph names it in its pull
  request. Detail: [docs/testing.md](docs/testing.md).

```bash
bash ci/lint.sh
bash ci/t1.sh            # typecheck, build, the unit tests with coverage
npm run release:check
```

## Rules that break a host or a user if missed

- Every PR that changes tracked files updates `package.json`,
  `package-lock.json` and `CHANGELOG.md`.
- No file, tool answer or skill says an exchange is missing or unsupported.
- A hand-typed exchange address belongs only inside a rendered block.
- Bump `Registry version:` in every row change of `registry/robinhood.md`, and
  regenerate its `.json` copy. A row merged on `main` reaches every running
  proxy within the hour, with no release.
- Whether an address is a deposit is always read from the graph, never judged
  from counts.
- A contract recipient (a router, a pool manager) is never the buyer.
- `plugin/skills/` must equal `skills/`: run
  `node scripts/sync-plugin-skills.mjs`.
- Every protocol skill names a tool door, and the door's description carries
  the rule the skill opens with. Some hosts read only tool descriptions.
- Never write a recorded eval answer by hand.

## When you do X, read Y

| You do this | Read this first |
|---|---|
| Add or change an exchange, a registry file or a lookup tool | [docs/exchanges.md](docs/exchanges.md), [registry/README.md](registry/README.md) |
| Change a skill, a tool description, a result hint or an eval | [docs/skills-and-evals.md](docs/skills-and-evals.md), [docs/evals.md](docs/evals.md) |
| Add an AML tool, or prepare a pull request | [docs/contributing.md](docs/contributing.md) |
| Change the proxy or a host's set-up | [docs/mcp-proxy.md](docs/mcp-proxy.md) |
| Change a graph contract | [docs/graph-tools.md](docs/graph-tools.md), [docs/graph-query-compatibility.md](docs/graph-query-compatibility.md) |
| Rename or remove something public | [docs/stability.md](docs/stability.md) |
| Debug locally | [docs/debugging.md](docs/debugging.md), [docs/development.md](docs/development.md) |
| Understand the code | [docs/architecture.md](docs/architecture.md) |

## Public Documentation

- README and docs should start from user workflows: install, configure Chain
  Insights Graph access, and run AML tools.
- Local debugging docs may mention localhost endpoints and environment
  variables, but must avoid private filesystem paths and private repository
  topology.
- Planning catalogs belong outside this public repository and are ignored by
  git.
