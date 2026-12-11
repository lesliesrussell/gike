# Install and get started

Gike builds as a standalone executable. End users do not need Bun, Rust, Node, a local Pubky server, or administrator access.

## Install a prebuilt bundle

Use the install bundle matching your operating system and CPU, such as `gike-install-darwin-arm64.tar.gz`. Extract it, then run this single command from the extracted folder:

```sh
sh install.sh
```

The installer checks the archive checksum and the included binary checksum, tests compatibility with `--version`, and installs atomically into `~/.local/bin/gike`. It prints the exact command to start Gike and tells you if that directory needs adding to PATH. It does not edit your shell settings, read credentials, or touch account data. To install elsewhere:

```sh
sh install.sh --prefix '/path/to/my tools'
```

Run the same command with a newer bundle to update. A failed checksum or incompatible executable keeps the existing installation. Checksums detect damage; they are not publisher signatures. macOS builds have an ad-hoc signature and are not Apple-notarized.

**Distribution status:** the source is public at [lesliesrussell/gike](https://github.com/lesliesrussell/gike). Prebuilt releases are not published automatically. The tested macOS arm64 bundle is built locally under `dist/`; the package workflow also prepares artifacts for macOS and Linux. Use the maintainer-provided bundle or build from source until a release is published. Obtain the bundle from the project maintainer. Linux installation/runtime checks are defined in CI but were not run locally on Linux.

From a developer checkout, after `bun run build`, the equivalent one-command install is:

```sh
sh scripts/install.sh
```

## First launch

Run `gike`. A fresh local account opens guided setup:

1. **Use my existing Pubky identity** explains the identity-only request, then opens your signer. This grants no file access and does not publish anything. After approval, Gike reads your existing public profile.
2. **Import encrypted recovery** imports a compatible recovery file with a hidden passphrase and keeps the root key in OS secure storage. It does not replace a different selected identity.
3. **Create with an invitation** accepts an official homeserver invitation; provider admission rules still apply.
4. **Browse without signing in** starts public browsing. You can run setup later.

The connected-profile screen offers a first post, profile editing and People. Writing a post saves a local draft. Ctrl+S previews it; publishing asks for post-only access. Profile edits request their own permissions after review. A connected identity whose profile cannot load remains saved, with a retry option and access to local drafts.

Run `gike setup` or choose **Settings → Guided setup** to return. Existing accounts and users who skipped setup go straight to People on future launches. Direct commands such as `gike posts` still open their requested screen; headless CLI/MCP startup never opens onboarding or a browser.

## Recover without losing work

- **Offline:** check the connection and retry. Gike keeps local drafts and saved access. Setup profile reads can be retried with **Reload public profile**.
- **Expired or revoked access:** use **Settings → Renew action permissions**, choose Posting, Profile or Following, then retry the original action. Only that scoped grant is reset; your identity and drafts remain. If the network is unavailable during revocation, Gike keeps the grant and reports the failure.
- **Interrupted publication:** the submitted message and public destination remain saved. Open it in **Posts**, choose **Verify or retry publication**, review, then retry that same message. Do not create another copy. Different content at the destination is never overwritten; a post deleted elsewhere is not recreated from a published receipt.
- **MCP/CLI authorization:** start the relevant `auth.start` request and poll it after signer approval. An approved replacement grant is used by the next action, including in a long-running MCP process. Failed post publication returns its original `post.publish` id/revision in an actionable `retry` field.

Default account data lives under `~/.local/share/gike`; OS secure storage holds scoped credentials and optional root keys. `GIKE_DATA_DIR` selects an isolated account and credential namespace. Upgrading the executable does not move or delete these.

## Verification

`bun test` includes isolated setup, offline recovery and installer checks. `bun run test:package` installs the real release into a temporary prefix with Bun/Rust absent from PATH, walks first-run browsing and navigation, and initializes its MCP server. `GIKE_E2E_MODE=mcp bun run test:e2e:local` uses real local Pubky services to connect a fresh identity without file scopes, display its existing profile, and separately authorize and verify its first TUI post. Temporary identities and files are removed; no production profile is modified.
