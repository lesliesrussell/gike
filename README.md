# Gike

A Pubky client with a native terminal UI, JSON CLI, and stdio MCP server.
Use your existing Pubky identity to find people, manage your profile and contact
card, keep a private address book, and publish posts. No separate Gike account or
custom contact-card format.

## Get started

From source, with [Bun](https://bun.sh) installed:

```sh
git clone https://github.com/lesliesrussell/gike.git
cd gike
bun install --frozen-lockfile
bun start
```

A fresh launch offers guided identity setup or public browsing. Connecting an
existing identity requests no file permissions. Public actions request their own
scoped access after you choose and review them.

To build and install a standalone executable:

```sh
bun run build
sh scripts/install.sh
```

End users with a prebuilt install bundle can run `sh install.sh` without Bun or
Rust. The installer verifies checksums and installs to `~/.local/bin`.
Prebuilt releases are not published automatically. See the
[installation and recovery guide](docs/install.md) for platforms, custom prefixes,
updates, signing limitations, and troubleshooting.

## Use Gike

| Command           | Opens                                            |
| ----------------- | ------------------------------------------------ |
| `gike`            | Guided setup on first launch; People afterward   |
| `gike setup`      | Connect an identity and see your next steps      |
| `gike posts`      | Saved drafts, review, publish, and verification  |
| `gike card`       | Existing Pubky profile and contact-card editor   |
| `gike book`       | Private local address book                       |
| `gike identity`   | Native signup and encrypted identity recovery    |
| `gike backup`     | Encrypted public/private data backup and restore |
| `gike api schema` | JSON operation catalog and argument schemas      |
| `gike mcp`        | Stdio MCP server                                 |

From source, replace `gike` with `bun start`. In the TUI: **1** People,
**2** Contacts, **3** Profile, **4** Settings, **5** Posts. **Esc** goes back or
cancels an operation. A multiline post uses **Ctrl+S** to preview before publishing.

Post drafts survive restarts. Publishing freezes the reviewed message and its
destination; retrying the same saved post verifies or completes that publication
without creating another post ID. Profile edits preserve existing formats and
unknown fields. Separate grants cover posting, following, profile editing, and
backup/restore.

Credentials and optional root keys stay in OS secure storage. Private contacts
and unpublished drafts live in the local SQLite database and are **not encrypted**.
New backup archives encrypt both their manifest and file contents.
`GIKE_DATA_DIR` selects an isolated account. See [data handling](docs/features.md)
for scopes, storage paths, limits, and recovery behavior.

## Automation

```sh
gike api status
gike api post.draft.create --content 'Hello from Gike'
gike mcp --read-only
```

The CLI and MCP server share the TUI's account and drafts. Headless mode never
opens a browser. Mutating public operations require explicit confirmation;
publishing and restore also require a current review revision. See
[headless commands and MCP setup](docs/headless.md).

## Development

```sh
bun run check
bun run format:check
bun test
bun run build
bun run test:package
```

`bun run test:e2e:local` provisions real local Pubky services and temporary
PostgreSQL, exercises the TUI and MCP flows, then removes its test data and
credentials. It requires Rust and PostgreSQL tools in addition to Bun. See
[testnet acceptance](docs/testnet-e2e.md) and [contributing](CONTRIBUTING.md).

The app currently supports plain-text posting; attachments, replies, and editing
published posts are not implemented. Gike does not send email, make calls, or
implement a separate messaging protocol. Native identity signup still requires
an official provider invitation.

[Documentation index](docs/README.md) · [Pubky](https://pubky.org) ·
[Pubky SDK](https://github.com/pubky/pubky-homeserver)
