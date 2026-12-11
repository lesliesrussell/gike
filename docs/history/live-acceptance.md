# Public browsing and action authorization acceptance

> Historical record from development on 2026-12-10. Behavior and test counts below may be superseded. See the [current documentation](../README.md).

1. Start Gike on a fresh profile. People should appear immediately, with no
   Connect/Login screen, browser launch, Keychain access, or authentication wait.
2. Search, discover, read profiles and explore public relationships without any
   identity. Missing personal lists should explain that no identity is saved,
   not send the user to a Gike login.
3. Choose Follow and confirm the public action. Only now may Passport request
   Pubky follow-list authorization. Cancelling must return to browsing.
4. Approve with the intended Pubky identity. Verify the actual follow record is
   acknowledged before the UI reports success.
5. Restart Gike. Public browsing must still appear immediately. A later follow
   should restore saved access without repeating approval when it remains valid.
6. Under desk Settings, open Pubky recovery or forget saved access. Forgetting
   must revoke this client's grant and clear the local identity without altering
   public follows, profiles or another application's authorization.
7. Opening My Pubky card still uses the existing card application. Its own
   authorization belongs to that app, not to a separate Gike account.

Automated tests verify no startup authorization or credential access, action-only
requests, restoration on subsequent actions, cancellation/late approvals,
permission boundaries, and the retired standalone connect command. Public search
and profile rendering previously passed a live read-only acceptance. The old
Passport authorization and OS credential restore were also verified live;
the action-scoped public follow has now been verified with explicit user approval.

## Live follow and restart verification — 2026-12-10

In the visible cmux demo, searched for John Carvalho, opened his profile and
connections, confirmed Follow, and received the user's Passport approval. The
homeserver acknowledged the write. Restarting exposed an empty indexed following
list: the account had a legacy profile but the app had written a v1 follow.

Fixed follow writes to select the owner profile's layout, including repairing a
v1-only copy for a legacy owner. The legacy follow body matches upstream
`PubkyAppFollow` (`created_at`); no profile migration or profile permission is
required. Completed the same already-approved follow using the saved grant.

After restarting the patched app, People I follow displayed John Carvalho from
the public homeserver, and opening his profile displayed Unfollow. The demo was
left open there. This proves persistence independently of Nexus catching up;
it does not assert that Nexus has indexed the relationship yet. Counts and other
public profile details still come from Nexus.

Regression coverage includes the legacy-layout repair and fresh-client following
reads with missing indexed relationships/profiles. `bun test`: 24 passing;
`bun run check`: passing. Card editing still opens the existing card application.

## Native profile editor — 2026-12-10

`bun start card` now opens the native editor. In the actual visible terminal,
loaded the existing saved identity's standard profile and mypubky card directly
from public homeserver storage. Verified name, bio and existing email link; the
obsolete Gike card is separate and backed up locally. No new identity or browser
login was needed for this read. No real public profile edits or deletions were
made during this implementation verification.

Profile editing uses a separate OS credential-store entry and only specific file
capabilities. Editing preserves unknown top-level and unchanged link fields,
existing avatars/backgrounds and payment settings. Legacy profiles retain the
legacy path; existing v1 documents are validated using the official decoder.

Before a write, the editor re-reads the reviewed records after authorization and
refuses detected external edits. Homeserver operations are not a transaction:
acknowledged progress is retained in the draft for a partial-save retry. A write
between the check and PUT cannot be ruled out. The draft is session-local.

Old-card removal is a distinct reviewed action, backed up before deletion, with
only `/pub/gike/card.json:rw` requested. The default choice keeps the old card.
The app cannot restore that deleted file from this screen; local export retains
the full snapshot. Actual deletion requires user confirmation and Passport approval.

Automated checks: 34 tests passing and TypeScript passing, covering native
editing/review/save, no-op saves without authorization, epoch preservation,
missing/new profiles, exact-file scopes, stale edits, partial writes and narrow
legacy cleanup. Image/video uploads and identity creation still use existing
Pubky applications; they have not been implemented natively here.

The final read-only probe loaded the real name, bio, one email link and legacy
card, then generated an unchanged save plan: zero writes. The live terminal
contact-link screen also displayed the preserved email. Legacy public removal
was proposed separately and remains pending the user's decision.

## Old public card removal — 2026-12-10

The user explicitly requested removal without a backup. With Passport approval
for the one obsolete file, deleted `/pub/gike/card.json` and verified its absence.
Compared standard profile and mypubky card documents before/after: unchanged.
No new backup was created by this operation, and its temporary grant was revoked.

## Native contact loop — 2026-12-10

The previous People view omitted mypubky-specific contact methods, including
email. Added a direct public-card reader and explicit external contact-method
handoff, private address-book aliases/notes, existing-link sharing, and direct
key/card-link resolution without requiring an index entry. Saving a contact is
independent of public follows and requires no authorization.

The live terminal opened the user's existing card URL inside Gike and displayed
the current name, bio and published email. Public profile/card records were read
only; the obsolete card was not fetched by the visitor reader. A separate live
acceptance uses a disposable address book to exercise private save, close/reopen,
and offline cached reading, without changing the real address book or publishing.

Automated contact coverage includes executable links/mail commands, stale index
links removed from the homeserver, email/extra socials, identity mismatch,
independent aliases for identical names, restart/export, explicit link-opening
review, no login/public follow on private save, and direct unindexed-key lookup.
The native profile editor also edits extra social links without resurrecting a
removed link from old card settings. Private notes never appear in shared links.

Live contact acceptance passed using the user's public key and a disposable local
directory: real public card (one email method), private save, reopen after restart,
and offline saved-card reading. The temporary address book was removed. No browser,
authorization, actual address-book changes, profile writes or backups were made.
The existing live People-search acceptance also passed with the new card reader.
Final checks for this pass: 41 tests, 224 assertions, TypeScript passing.

## Native setup, media, Paykit and backup — 2026-12-10

Added TUI entry points for SDK direct-signup invitations, encrypted recovery-file
import/export, hidden typed/pasted passphrases, local signed grant approval,
avatar/background file staging, Paykit donation settings, and public/all-storage
backup/restore. CLI `identity` and `backup` now open native screens.

Local-key mode is explicit and stores the root key in a separate OS secret.
Existing Passport identities are not copied, replaced, or automatically migrated.
A provider invitation is still required for registration. This integration does
not bypass a provider's admission checks. Local keys approve only a matching
selected identity; other-app approvals require their client/scopes to be reviewed.

Checked real SDK encrypted recovery roundtrip and grant-request parsing with
isolated fake secure storage. Registration/approval/provider mutations use
injected ports in tests, not the user's production identity. New media and Paykit
writes are checked for ordering/scopes and metadata preservation using simulated
homeserver storage. Media paths match upstream mypubky SHA-256 filenames; receiving
addresses use upstream Paykit method IDs and checksummed address validation.

Backups support raw public/private storage bytes with size/path/hash/owner checks.
Restore validates every blob before requesting access, binds the reviewed manifest,
and requests public-write or full-write scopes as appropriate. All-storage backup
requests read-only access. These temporary grants are not persisted and are revoked
at operation completion. Archives are not encrypted, do not contain root/scoped
keys, and require a separately exported recovery file for identity recovery.
Restores overwrite matching paths without deleting unrelated files. Operations
are not atomic across the homeserver. Limits and partial behavior are shown in UI.

The actual terminal backup menu was inspected without running a data operation.
No production identity, root key, avatar/background, payment target, backup or
restore was created or changed during this feature verification. Hosted signup,
local signer relay exchange and production media/payment/private-storage writes
still need an explicitly selected real/test identity and provider invitation for
live acceptance. Ordinary directory/contact reads remain separately verified live.

## Real local-service end-to-end acceptance — 2026-12-10

The seven-stage new-user TUI workflow now passes against real Pubky 0.20.0
homeserver, routing/approval relays and temporary PostgreSQL. It covers native
signup and local signed approval; profile/email/media/Paykit publication; unindexed
card reading; encrypted recovery export and fresh-profile TUI import; six-file
public/private backup; deliberate deletion followed by verified restore; and
scoped-session restoration after restart. See [the full report](../testnet-e2e.md).
All temporary user credentials/files were removed, and services were stopped.
Production identity and data were untouched. Final checks: 51 tests and TypeScript.

## Usability, encrypted backup and packaging — 2026-12-10

Implemented remembered menu selection, People/Contacts/Profile/Settings shortcuts,
media-folder browsing, busy progress and Escape cancellation after the current
request. Draft text and media bytes persist in protected local SQLite tables;
unfinished fields survive restart offline, even if the source image was removed.
Reload has explicit discard confirmation. A completed save clears its draft.

New TUI archives encrypt paths/manifest and each file directly with AES-256-GCM,
context-bound authentication and random nonces; scrypt derives keys from the hidden,
confirmed passphrase and random salt. No plaintext staging archive is written.
Private backup APIs reject missing encryption. Passwords are not saved or sent.
Wrong passwords/tampered blobs fail before restore authorization. Legacy plaintext
archives remain importable with a clear review notice. Local drafts/address-book
SQLite data is not encrypted by this change.

The updated seven-stage TUI workflow passed against real temporary Pubky 0.20.0
services, including encrypted full backup/unlock/restore. 56 tests (299 assertions)
and TypeScript pass. A temporary OS credential profile was used and cleaned up.

Built a standalone macOS arm64 binary and checksummed tar archive. After macOS
ad-hoc signing, the copied executable ran outside the repository with Bun absent
from PATH, rendered the native TUI, navigated to Contacts and exited cleanly.
The package-check CI workflow covers macOS/Linux builds; Linux has not been run
locally. No Apple Developer signing/notarization or automatic publication was done.

Production GET-only provider checks succeeded. Actual production registration is
pending a provider invitation/user verification; the existing identity was not used
as a test account. See ../production-provider-check.md for exact endpoints/results.
