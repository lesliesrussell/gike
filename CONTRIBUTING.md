# Contributing

Use Bun for dependency management, TypeScript execution, builds, and tests.

```sh
bun install --frozen-lockfile
bun run check
bun run format:check
bun test
```

Run `bun run format` to format source, tests, scripts, configuration, and docs.
Type checking rejects unused imports and locals. Keep `bun.lock` committed.

## Project layout

| Directory       | Purpose                                                     |
| --------------- | ----------------------------------------------------------- |
| `src/`          | TUI, JSON CLI, MCP server, domain operations, and storage   |
| `scripts/`      | Build/install tooling and repeatable acceptance harnesses   |
| `tests/`        | Isolated Bun tests, including terminal and MCP interactions |
| `docs/`         | Current usage and implementation guides                     |
| `docs/history/` | Superseded research and manual acceptance records           |
| `dist/`         | Generated executables and install bundles; ignored by Git   |
| `.cache/`       | Local testnet build cache; ignored by Git                   |

The CLI and MCP operation catalog lives in `src/headless-schema.ts`; shared
operations live in `src/headless.ts` and domain modules such as `src/posts.ts`.
Keep public content inert and preserve Pubky's existing schemas and unknown fields.
MCP stdout is reserved for JSON-RPC; diagnostics belong on stderr.

## Acceptance checks

```sh
bun run build
bun run test:package
bun run test:e2e:local
```

The package check installs the real archive into a temporary directory, runs the
TUI without Bun/Rust on PATH, and initializes an MCP client. The local-service
harness needs Rust, PostgreSQL command-line tools, and available testnet ports.
Use `GIKE_E2E_MODE=mcp bun run test:e2e:local` for the MCP/guided-setup subset.
See [testnet setup](docs/testnet-e2e.md).

Optional live checks only read public data. The contact check writes its private
address book in a disposable local directory:

```sh
bun scripts/people-live.ts <search-query> [expected-name]
bun scripts/contact-live.ts <public-key-or-mypubky-link>
bun scripts/check-latest-post.ts <public-key-or-mypubky-link>
bun run check:provider
```

Use temporary identities and directories for mutation tests. Do not use a
maintainer's real profile, root key, or saved credentials as test fixtures. New
network operations should be testable with injected SDK/storage ports. New
public writes need an explicit action and review appropriate to their scope;
retries must preserve acknowledged progress.
