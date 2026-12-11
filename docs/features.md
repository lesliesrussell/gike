# Features and data handling

## Native identity and recovery

`bun start identity` opens native identity controls. Local-key mode is optional:

- **Create with signup invitation** accepts the provider's official
  `pubkyauth://direct_signup?hs=…` link, reviews the homeserver, stores a newly
  generated SDK key in OS secure storage, then registers with the provider.
  Failed signup retains that key for retry. Provider invitations/admission rules
  still apply; Gike does not supply a free account or bypass verification.
- **Import encrypted recovery file** uses the SDK recovery format and hidden
  passphrase input. An imported key cannot silently replace a different identity
  already selected in this local profile.
- **Export encrypted recovery file** requires a new filename and a confirmed
  passphrase of at least 12 characters. Files use mode 0600 and are never overwritten.

Root keys are stored only in the OS credential store, separately from scoped app
sessions. They are not placed in SQLite, logs or data backups. If secure storage
fails, native creation/import fails rather than writing a plaintext key file.
A Passport identity is not automatically copied: import its compatible encrypted
recovery file to use local-key mode, or continue using Passport/Ring as signer.

With a selected local identity, confirmed Gike actions obtain scoped grants
through the SDK signer without a browser. Following, profile editing and
backup/restore use separate grants. Backup/restore grants are temporary, not
persisted, and are revoked when the operation finishes. Settings also accepts another app's
signed grant link, displays its client/scopes, and offers explicit local approval.
Legacy requests can still be handed to Passport. Root keys are never shared with
another app; approvals use the SDK protocol.

**Forget saved Pubky access** revokes saved grants and clears the selected
identity. It keeps a locally created/imported root key in secure storage; it does
not delete your only identity recovery material or modify public records.

## Profiles, media and receiving payments

`bun start card` edits the existing shared profile and mypubky card settings:
name, bio, status, contact links, post/tag visibility, position/background mode,
avatar, background image/video, donation visibility and Bitcoin receive address.

Browse folders and supported media inside the TUI, or enter a local path to stage a file. Images support PNG, JPEG, GIF, WebP
and AVIF; backgrounds additionally support MP4/MOV, WebM and Ogg. Signature and
size checks run before authorization (10 MiB limit). SVG/HTML are not uploaded.
Enter `-` in the media chooser to clear a reference. **Review and save** displays
staged filenames/sizes and the public receiving address before publication.

Uploads use mypubky's content-addressed `/pub/mypubky.com/files/` layout. The
card remains at `/pub/mypubky.com/card.json`; Bitcoin method IDs/receiver values
use the established `/pub/paykit/v0/` representation. Bitcoin checksums, networks
and supported address types are validated before publishing. This configures a
receiving address; the app does not send funds or initiate payments. Disabling
donations hides the card's donation controls; existing shared Paykit endpoints
are retained because another app may use them.

Existing v1 profiles remain at `/pub/social/v1/profile.json`; otherwise the
legacy `/pub/pubky.app/profile.json` layout is used. No automatic epoch migration.
Only HTTP(S) links enter the shared profile; email, telephone and overflow links
use mypubky extras. Existing unknown fields, unchanged link metadata, media and
unrelated settings are preserved. Extra social links are editable too.

Public reads/local edits need no grant. Saving requests only relevant profile,
card, upload and Paykit scopes. The editor rechecks reviewed documents after
authorization for external edits. This is not an atomic multi-file transaction;
acknowledged progress is kept in the draft for retry after a partial save.
Unsaved text and staged media bytes are saved in the protected local database,
including unfinished text fields. Reopening the profile restores the draft even
when offline or after the original image file was removed. Reload requires an
explicit discard confirmation; saving clears the completed draft. Drafts are
local and unencrypted, like private address-book entries. **Preview public card** reads the published
card inside the TUI; **Open web presentation** is optional.

An obsolete `/pub/gike/card.json`, if present, is shown separately, not merged
into your profile. Explicit archive review controls its deletion. Prototype data
and profile snapshots can be exported locally; no public data is deleted on launch.

## Find people and keep contacts

Search accepts names, `pk:` prefixes, full keys and existing mypubky links.
Direct keys read public homeserver documents even before indexing. Discovery,
social counts and recommendations use Nexus. Own follows read the homeserver.

Native cards combine shared profile links, mypubky email/overflow links and extra
socials. The reader does not fetch linked websites, images or scripts. Unsupported
URLs, credentials and mail-header commands are omitted. Links stay inert until
selected/reviewed. Email opens your mail application to compose; Gike sends no
message. Phone and chat links use the corresponding external service/application.
Gike is a contact-directory client, not a replacement email/calling protocol.

**Save to address book** binds a private alias and notes to the public key.
This is local and independent of public follows: no login, public write or
notification. Opening saved contacts refreshes their public details; during an
outage the saved card remains available with an offline notice. Sharing shows
only the existing public card URL/key, excluding private aliases and notes.
`bun start book` opens the address book; noninteractive use prints local matches.

## Native backup and restore

`bun start backup` offers explicit operations; none runs automatically:

- **Public-data backup:** public files/profile/media, without authorization.
- **All-data backup:** public and private storage trees, requiring `/:r` approval.
- **Restore:** verifies manifest, owner, paths, sizes and SHA-256 hashes before
  authorization. Public archives require `/pub/:rw`; all-data archives require
  `/:rw`. Restores overwrite matching paths, retain other files, and can partially
  complete on network failure. Retry writes the same verified files again.

Backups copy raw storage bytes as stored and do not export scoped encryption keys
or root keys. Export an encrypted identity recovery file separately to preserve
identity recovery. New TUI archives encrypt both the manifest (including paths) and every file
using AES-256-GCM with independent nonces and context-bound authentication. A
32-byte key is derived with scrypt (N=32768, r=8, p=1), a random 16-byte salt and
a user-confirmed passphrase. Plaintext staging files are not written. Passphrases
are never persisted or sent to the homeserver. Private-data backup APIs require
encryption too. Legacy unencrypted archives remain readable for migration. Limits are 5000 files, 10 MiB/file and 250 MiB total.
Directories/files use 0700/0600. Existing directories are not overwritten.
Interrupted exports have no completed manifest/envelope and cannot be restored.
These archives are local to Gike's backup implementation, not the desktop
Pubky Backup application's database format. Homeserver snapshots are not atomic.

## Local data and commands

The database is `~/.local/share/gike/gike.sqlite` (directory 0700, file 0600).
`GIKE_DATA_DIR` selects an isolated local profile and OS credential-store names.
SQLite contains private aliases/notes, public caches and prototype/profile
snapshots, not credentials. **Export local backups and old data** writes a new
0600 JSON file including the address book. That export is not encrypted.
Bun's OS Secrets API is experimental.

```sh
bun start social
bun start card
bun start identity
bun start backup
bun start book
bun start search John
bun start person <public-key-or-mypubky-link>
bun start share
bun start status
bun start forget-identity
bun start export-local ./local-data.json
```

Retired prototype publication commands cannot write a custom Gike card.
