# Headless CLI and MCP

Gike exposes its Pubky operations through JSON commands and a stdio MCP server. Both share the TUI's database, local drafts, address book and scoped credentials. Headless startup does not load the TUI, open a browser, or listen on a network port.

## Commands

Use `dist/gike` after `bun run build`, or `bun src/cli.ts` during development.

```sh
gike api schema
gike api status
gike api contacts.list
gike api people.search --query Alice
gike api profile.draft.get
gike api profile.draft.update --revision <revision> --bio 'My updated bio'
gike api profile.review
gike api profile.publish --revision <review-revision> --confirm
```

Every operation returns JSON: `{ "ok": true, "result": ... }` or `{ "ok": false, "error": { "code": "...", "message": "..." } }`. Failures exit with status 1. `api schema` lists the complete operation catalog and argument schemas. Arrays and objects accept JSON values. `--input file.json` or `--input -` accepts a JSON argument object instead of flags (maximum 1 MiB).

Add `--data-dir /absolute/path` to use an isolated local account. Otherwise Gike uses its normal data directory. TUI and headless processes sharing a directory use revision checks to preserve newer drafts. A conflict requires reloading and reviewing the latest draft. A revision detects stale state; it does not prove human approval.

Private address-book edits do not publish anything or follow someone. Public mutations require `confirm: true`. Profile publishing and backup restore also require the revision returned by the current review.

## MCP configuration

Build first, then configure your MCP host with an absolute executable path:

```json
{
  "mcpServers": {
    "gike": {
      "command": "/absolute/path/gike/dist/gike",
      "args": ["mcp"],
      "env": {
        "GIKE_DATA_DIR": "/absolute/path/to/local-account"
      }
    }
  }
}
```

For browsing only, use `"args": ["mcp", "--read-only"]`. This advertises only read operations; those can still expose private local contacts or backup contents to the MCP host. Only connect hosts you trust with that account. Tool names are operation names prefixed with `gike_`, replacing dots with underscores; for example `gike_profile_review`.

Stdout is reserved for MCP JSON-RPC. No HTTP server or remote-access authentication layer is provided. Your MCP host controls tool approval; `confirm` is an explicit argument, not an independent permission mechanism. Public profile content and links are untrusted data.

## Identity and authorization

Existing scoped grants and locally imported identities can be reused. When a scope needs external approval:

```sh
gike api auth.start --purpose profile --confirm
# Open the returned authorizationUrl yourself and approve in your signer.
gike api auth.poll
```

`auth.poll` returns pending or approved status. After process restart it allows up to one second for the SDK relay listener to receive its first response. Pending requests expire after five minutes; use `auth.cancel` before restarting. Profile authorization can optionally include `--media` and `--payments`. `--purpose follow` requests only follow permissions. Backup authorization takes `--purpose backup --access read` (or write for restore); its saved grant expires after five minutes and is consumed once and revoked by the backup operation.

Root keys, exported session secrets and pending authorization state are never returned in tool results. Credentials use the same OS secret store as the TUI. Identity import/export use encrypted recovery files. `access.forget` removes scoped access and the selected identity while retaining any locally stored root identity.

## Files and backups

Passphrases and registration invitations are supplied through local files, not direct command arguments. Protect these files yourself and remove them when finished; Gike does not delete caller-owned files.

```sh
gike api backup.create --directory /path/new-archive --scope all --secret-file /path/passphrase --confirm
gike api backup.review --directory /path/archive --secret-file /path/passphrase
gike api backup.restore --directory /path/archive --secret-file /path/passphrase --revision <review-revision> --confirm
```

New backups encrypt their manifest and payload. Restore verifies archive contents and the selected identity before requesting write access. Local address-book exports are plaintext and explicitly identified as such. File paths refer to the machine running Gike, not the MCP host's remote filesystem.

## Repeat the real MCP acceptance test

```sh
GIKE_E2E_MODE=mcp bun run test:e2e:local
```

Requires Bun, Rust and PostgreSQL command-line tools. The harness starts the official local Pubky testnet and temporary PostgreSQL, creates an isolated identity, and drives the official MCP client over stdio. It checks profile/contact reads, private contact save, draft review, stale revision rejection, external signer approval across server restart, scoped publish, TUI readback, and encrypted full backup/restore with one-use grant cleanup. The test signer holds only the temporary identity; this does not exercise a human clicking Passport or mutate a production account. Temporary files and OS credential entries are removed afterward.

The test-only server entrypoint injects local SDK/storage services into the same MCP server and application operations. Production CLI routing has no testnet override. The packaged executable is separately tested for stdio initialization/tool calls and native TUI startup with Bun absent from PATH using `bun run test:package`.

## Publish a plain-text post

Open `gike posts` or press **5** in the TUI. Choose **New post**, type a message (Enter adds a line), then **Ctrl+S** to review it. Select **Publish this message** only after checking the account and exact text. Draft edits are saved locally as you type. **Esc** returns to the saved draft list. Posts support up to 2000 Unicode characters; attachments, replies and editing an already published post are not implemented.

The same workflow is available through JSON commands and MCP:

```sh
gike api post.draft.create --content 'Hello from Gike'
# Keep the returned id and revision.
gike api post.draft.update --id <id> --revision <revision> --content 'Updated message'
gike api post.review --id <id>
# If post authorization is needed:
gike api auth.start --purpose post --confirm
# Approve the returned link in your signer, then:
gike api auth.poll
gike api post.publish --id <id> --revision <review-revision> --confirm
gike api post.draft.list
```

MCP exposes these as `gike_post_draft_create`, `gike_post_review`, `gike_post_publish`, etc. Posting uses a separate scoped grant for `/pub/social/v1/posts/:rw`; it cannot edit your profile, contacts, follows or private data. Posts use the official v1 `note` format. No legacy post copy or profile migration is created.

Publication saves the destination and freezes the reviewed content before contacting the network. The response includes a public link and `verified: true` only after reading back the exact stored post. If a request fails or the process stops, retry **the same id and revision**. Gike checks the same destination and refuses to overwrite different content. Submitted drafts remain immutable even if authorization fails; compose a new draft if you want different text. Published receipts remain locally available. Creating a new draft always creates a new destination, even when its text matches another post.

Post drafts and receipts live in the local SQLite database and are included in plaintext local exports. Homeserver backups cover published data, not unpublished local drafts. Read-only MCP mode can read private draft text but cannot compose or publish. Give this access only to hosts you trust.
