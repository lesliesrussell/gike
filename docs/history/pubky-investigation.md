# Pubky fit investigation — 2026-12-10

> Historical record from development on 2026-12-10. Behavior and test counts below may be superseded. See the [current documentation](../README.md).

> Historical investigation. The subsequent product decision is to use mypubky
> directly, without a Gike card schema/editor/publisher. See README.md for the
> current launcher architecture; proposed custom-card work below is superseded.

## Decision

Gike should become a turnkey client for the existing Pubky ecosystem. Its value
is installation, onboarding, sensible defaults, consistent presentation, and
recovery. Do not build a competing identity system, homeserver protocol, generic
indexer, or messaging protocol to deliver the contact-directory experience.

The investigation covered the organization inventory, the READMEs of relevant
infrastructure and application repositories, selected integration guides and
source interfaces, and the current application here. This is a source/document
review, not a security audit or an end-to-end verification of hosted services.
No real identities were created, providers provisioned, or messages published.

## What already exists

| Component                                                                               | Existing capability                                                                                              | Gike's use                                                                                                  |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [pubky-homeserver](https://github.com/pubky/pubky-homeserver)                           | Public/private storage, signup, grant auth, JS/WASM and Rust SDKs, local testnet                                 | Use its client APIs; offer an operator installation separately                                              |
| [pkarr](https://github.com/pubky/pkarr) / [mainline](https://github.com/pubky/mainline) | Signed public-key routing records over the Mainline DHT                                                          | Use indirectly through the SDK; do not invent a directory for locating a known identity                     |
| [pkdns](https://github.com/pubky/pkdns)                                                 | DNS resolution for public-key domains                                                                            | Optional web-facing integration, not a prerequisite users configure                                         |
| [pubky-passport](https://github.com/pubky/pubky-passport)                               | Browser signer, identity creation/restoration, Google and optionally Apple onboarding, encrypted provider backup | Primary low-friction browser onboarding candidate                                                           |
| [pubky-ring](https://github.com/pubky/pubky-ring)                                       | Mobile identity creation/import, approval, recovery, revocation, homeserver management                           | Alternative signer for people who already use it or want mobile key custody                                 |
| [homegate](https://github.com/pubky/homegate)                                           | Signup token issuance with configurable verification methods                                                     | Infrastructure behind a managed signup path; not a screen ordinary users should configure                   |
| [pubky-social-specs](https://github.com/pubky/pubky-social-specs)                       | Shared profile, links, status, follows, tags and other social schemas                                            | Read existing profiles and preserve interoperability                                                        |
| [mypubky](https://github.com/pubky/mypubky)                                             | Public card, edit flow, links, sharing QR, backgrounds, Pubky profile integration                                | Closest existing product to our contact-card idea; study its behavior and storage mapping                   |
| [pubky-indexer](https://github.com/pubky/pubky-indexer)                                 | Local client-side crawl and query engine with injectable transport/store/domain                                  | Candidate for local discovery and cached profiles without operating Nexus                                   |
| [pubky-nexus](https://github.com/pubky/pubky-nexus)                                     | Hosted aggregation, social graph, user/content/tag queries                                                       | Optional broader discovery provider; avoid making it the authority for saved contacts                       |
| [pinakes](https://github.com/pubky/pinakes)                                             | Index/search for external resources referenced on Pubky                                                          | Relevant later for business resources, places and external links; not necessary for the first people finder |
| [pubky-app-templates](https://github.com/pubky/pubky-app-templates)                     | Examples of auth, sessions, storage, encryption, proofs and events                                               | Reference for integration behavior and tests                                                                |
| [pubky-app-wrapped](https://github.com/pubky/pubky-app-wrapped)                         | Tauri shell, Rust network plugin, OS credential storage, per-app scopes, partial Tor integration                 | Strong reference/candidate for a desktop GUI shell; not a Bun TUI dependency                                |
| [pubky-backup](https://github.com/pubky/pubky-backup)                                   | Desktop backup of user data; testnet and mirroring experiments                                                   | Reuse supported backup concepts; do not equate identity recovery with data recovery                         |
| [pubky-dispatch](https://github.com/pubky/pubky-dispatch)                               | Encrypted inbox, admission, app coordination, provider moves, push hooks                                         | Closely matches the earlier switchboard conversation, but explicitly development-only for now               |
| [pubky-chat](https://github.com/pubky/pubky-chat)                                       | Chat vocabulary, schemas, vectors and admission/transport design                                                 | Future compatibility target, not a currently shipped TS chat library                                        |
| [http-relay](https://github.com/pubky/http-relay)                                       | ACK-based channel relay, bounded storage and optional persistence                                                | Existing auth/delivery infrastructure; not intrinsically a storage-free presence switchboard                |

## The most consequential findings

### 1. The contact-card application already has a close relative

`mypubky` publishes a public page per identity and supports owner editing, links,
profile tags, QR sharing and visual customization. Its source separates shared
profile information from application presentation settings. Gike should expose
this ecosystem's data rather than require users to maintain a disconnected card.

However, its README explicitly retains the older `/pub/pubky.app/profile.json`
layout and Nexus v0. New social schemas use `/pub/social/v1/profile.json` and
Nexus's current API is v1. These projects are not all at the same migration
stage. Implement version-aware reads before deciding on writes.

Sources: [mypubky README](https://github.com/pubky/mypubky#readme),
[profile serialization](https://github.com/pubky/mypubky/blob/main/src/lib/profile-data.js),
[social schemas](https://github.com/pubky/pubky-social-specs#readme).

### 2. Shared profiles are useful, but not a complete contact schema

The current TypeScript user model has a name, bio, avatar, status and at most five
HTTP(S) links. It does not accept arbitrary mailto/tel URLs in those links. Names
are 3–50 code points and bios at most 160. Our current record allows different
limits and richer methods, so it cannot simply be written to the shared path.

Recommended direction: consume the standard shared profile, then add only the
contact-specific extension we actually need (email/telephone, contact preference,
business/category and listing consent). Preserve unknown fields on read-modify-
write. Do not overwrite an existing avatar or other apps' links. A combined
withdrawal action must distinguish our listing from somebody's shared profile;
withdrawing Gike must not silently delete their entire Pubky social identity.

Source: [current user model and validator](https://github.com/pubky/pubky-social-specs/blob/main/pkg/src/models/user.ts).

### 3. We can substantially simplify onboarding with Passport

Passport handles identity creation/restoration in the browser, homeserver signup
through Homegate, and authorization approval. Existing browser identities can go
straight to approval. Ring remains an alternative rather than a mandatory phone
installation. Our TUI can open the Passport authorization page and let the SDK
receive the approval; it does not need a public localhost callback to learn the
identity.

The documented URL format is `/authorize#d=<encoded SDK authorization URL>`.
Approval is established only by the SDK returning a Session, never by a callback
or a successful browser page. For a native/TUI client, validate the relay-based
handoff on the supported SDK/signer versions, including cancellation and retry.

Passport's convenience has a concrete trust model. Provider credentials and the
Passport wrapping-key service participate in restoring encrypted identity
backups. The provider can potentially obtain both recovery components. This is
not the same custody model as an offline/self-managed key. Offer a clear path to
export recovery material and use another signer; do not claim provider-free
onboarding when using the hosted Passport path.

Sources: [Passport](https://github.com/pubky/pubky-passport#readme),
[integration contract](https://github.com/pubky/pubky-passport/blob/main/docs/integration.md),
[Homegate](https://github.com/pubky/homegate#readme).

### 4. A local indexer changes our discovery options

`@synonymdev/pubky-indexer` already separates network transport, storage and data
domain. It includes in-memory and IndexedDB stores; its store contract permits
other implementations. It exposes a social view and Nexus-shaped query adapter.
A Bun/SQLite integration should implement its store contract rather than
recreate its event-merging, crawl and deletion logic.

It is explicitly pre-1.0. The current default crawl follows links two hops from a
seed, with a 2,000-user scope cap. This is useful local/social discovery, not an
exhaustive global phonebook. Known identities and cards can work independently;
broad stranger/business discovery can use optional directory providers. A
custom contact domain may reuse the generic runtime, but is still integration
work, not a ready-made business directory.

Sources: [indexer API and limitations](https://github.com/pubky/pubky-indexer#readme),
[domain contract](https://github.com/pubky/pubky-indexer/blob/main/src/domain.types.ts),
[transport contract](https://github.com/pubky/pubky-indexer/blob/main/src/transport.types.ts).

### 5. A desktop packaging foundation exists too

`pubky-app-wrapped` already puts apps in separate Tauri windows/origins, routes
network operations through a Rust plugin, and persists credentials using OS
credential stores. These are precisely the responsibilities we should avoid
casually recreating in a webview. Evaluate extending/integrating it for the GUI;
retain OpenTUI for the terminal experience.

Its Tor support is not complete for all traffic. Its README says auth/owned
storage currently use direct SDK networking and are refused in the
"everything through Tor" mode. Do not advertise complete IP hiding merely
because the shell contains Tor.

Source: [wrapper status and trust boundaries](https://github.com/pubky/pubky-app-wrapped#readme).

### 6. Publishing and authenticity are different guarantees

Pubky explicitly documents that signed routing does not prove application-file
authenticity: a homeserver administrator can change stored tenant content.
Our current Gike adapter validates shapes and bounds, but does not independently
verify a card signature. Do not label the fetched card as author-verified just
because its public key resolved. If protection against a malicious host is a
requirement, reuse supported proof/signing mechanisms with a defined format and
verification contract before making that claim.

Public publication is also not private sharing. Unlisting cannot recall copies.
Homeserver migration needs data backup/transfer as well as a new routing record.

Source: [Pubky security model](https://pubky.org/security-model/).

## What turnkey should mean

Default experience:

1. Install and open Gike. Browsing a supplied public card needs no account.
2. Choose Create my card or Connect my existing identity.
3. Use the integrated Passport browser flow, or Ring if selected.
4. Import the existing shared profile instead of starting over.
5. Edit a preview; show exactly what publishing changes and where it is listed.
6. Publish; receive a usable public page/link and QR, not a raw storage path.
7. Return later already connected through securely persisted authorization.
8. Find/save people, open existing contact methods, and withdraw our listing.
9. Provide one recovery/backup screen with actual export and restore behavior.

No normal-user prompts for homeserver keys, relay URLs, schema paths, Nexus
versions, environment files or Docker. Keep advanced provider choices available.
Defaults still need ownership: who operates them, their signup policy, quota,
availability and supported versions. Do not silently assume public services
provide an unlimited production backend for a third-party app.

Separate operator experience: an opt-in, maintained deployment package for
people who want to host. Do not install the full social stack on every laptop.
`pubky-docker` explicitly describes its full Compose stack as development/
experimentation infrastructure, not production hosting. Use it for integration
testing, not as our production turnkey promise.

Sources: [Docker deployment scope](https://github.com/pubky/pubky-docker#readme),
[app templates](https://github.com/pubky/pubky-app-templates#readme),
[backup](https://github.com/pubky/pubky-backup#readme).

## Implementation order after this investigation

1. Prove Passport approval from the current Bun client with signed approval,
   explicit cancel/timeout, correct identity binding and a real homeserver.
2. Add a profile adapter for v1 and legacy reads; agree on the smallest extension
   for unsupported contact fields and listing consent.
3. Integrate OS-backed session storage and restore/revocation; avoid storing a
   bearer-equivalent credential in plain SQLite.
4. Deliver a public card view and actual share link compatible with our record
   choices. `mypubky` is a reference; it cannot display arbitrary Gike records
   automatically.
5. Test local indexer transport/store integration; expose coverage honestly and
   add selectable broader search providers when needed.
6. Package installation, upgrades, backup and first-run recovery. Validate on a
   clean machine without developer tools or preexisting Pubky state.

No application code was changed during this research pass.

## Maturity and reuse boundaries

- SDK: the upstream latest release inspected was v0.20.0 (2026-12-09), matching
  our installed version. Some ecosystem apps still pin v0.18.0. Test the exact
  release combination rather than treating every main branch as compatible.
- Indexer: package manifest says 0.1.0 and README says pre-1.0. Pin a tested
  version/commit and run contract tests for a new store.
- Dispatch: explicitly says not safe for real keys or funds; its known-issues
  document includes key handover/recovery and authority-rotation limitations.
  Defer it from the contact-card product's first release.
- Chat: spec, schemas and vectors exist, but its README says TypeScript packages
  have not been published and package/native directories are not present yet.
- Ring simulator: disposable test identities only; not production onboarding.
- `mypubky`: GitHub metadata reported no license and the tree inspection found
  no LICENSE/COPYING file. Treat it as a behavioral reference until reuse rights
  are established. The other principal protocol repos inspected report MIT.

Sources: [Dispatch status](https://github.com/pubky/pubky-dispatch#readme),
[known issues](https://github.com/pubky/pubky-dispatch/blob/main/docs/known-issues.md),
[chat package status](https://github.com/pubky/pubky-chat#readme),
[simulator](https://github.com/pubky/pubky-ring-simulator#readme).

Selected inspected HEADs, to make this moving ecosystem review reproducible:

| Repository         | Commit                                   |
| ------------------ | ---------------------------------------- |
| pubky-passport     | 3b6c303ebf4e4577d68c10d987a13eeb6a885ddb |
| pubky-indexer      | 77ae1c2c1c927cba424f06c00790c760428302c5 |
| pubky-social-specs | 7682986a9dddf9f858a15888367bcba2c2785ba6 |
| pubky-nexus        | d7cbf06fc14a07690a29679e4808452cedbea115 |
| mypubky            | 00528550a1fcaf1e98c50d56160fc34c35dfe20a |
| pubky-app-wrapped  | e0338f06956086432532ca8c14effdfa1c2f1fb9 |
