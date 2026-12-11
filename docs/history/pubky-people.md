# Pubky people: research and native integration

> Historical record from development on 2026-12-10. Behavior and test counts below may be superseded. See the [current documentation](../README.md).

Investigated 2026-12-10. Gike's former second option pointed at `pubky.app`, a
complete social client, rather than a standalone directory. The source tree
includes feeds, posts/replies, tagging, collections, notifications, profile
settings, people recommendations, relationships and search. A browser redirect
did not implement those experiences in Gike.

This change implements the people flow natively in OpenTUI. It consumes the
existing public APIs and standard records, not the website's HTML. Next/React
DOM components cannot be rendered directly in a terminal; Gike supplies terminal
views while reusing the network and social data model.

## What the upstream people flow does

- Name/key-prefix searches return user IDs, then the client hydrates profiles
  through the bulk users endpoint.
- Profiles combine details, links, counts, tags and relationship flags.
- Discovery offers global ranking and viewer-specific recommendations.
- Following, followers and friends are different social-graph streams.
- Follow/unfollow writes the user's own homeserver. Nexus indexes those writes
  asynchronously; an acknowledged write and an updated search result are not
  the same event.
- Local state keeps a relationship from flickering while the index catches up.

Sources inspected:

- [Search endpoint construction](https://github.com/pubky/pubky-app/blob/main/src/core/services/nexus/search/search.api.ts)
- [Search orchestration](https://github.com/pubky/pubky-app/blob/main/src/core/services/nexus/search/search.ts)
- [User/profile API](https://github.com/pubky/pubky-app/blob/main/src/core/services/nexus/user/user.api.ts)
- [Relationship streams](https://github.com/pubky/pubky-app/blob/main/src/core/services/nexus/stream/users/userStream.api.ts)
- [Official follow normalization and migration deletion paths](https://github.com/pubky/pubky-app/blob/main/src/core/pipes/follow/follow.normalizer.ts)
- [Local relationship/index-lag handling](https://github.com/pubky/pubky-app/blob/main/src/core/services/local/follow/follow.ts)
- [Live Nexus v1 schema](https://nexus.pubky.app/api-docs/v1/openapi.json)

The live schema inspected reports Nexus 0.4.1. It defines the following contracts
used by this implementation:

| Operation                        | Existing API                            |
| -------------------------------- | --------------------------------------- |
| Name-prefix lookup               | `GET /v1/search/users/by_name/{prefix}` |
| Public-key-prefix lookup         | `GET /v1/search/users/by_id/{prefix}`   |
| Hydrate search results           | `POST /v1/stream/users/by_ids`          |
| Discover/recommend/relationships | `GET /v1/stream/users?source=…`         |
| Full profile                     | `GET /v1/user/{public-key}`             |

## Implemented inside Gike

People opens a native screen, with name/key-prefix search, discovery, suggested
people, the saved identity's following/followers/friends, pagination, profile
details, public links/tags/counts, relationship browsing and explicit follow/
unfollow confirmation. Public browsing requires no sign-in. The action cannot
fall through to the browser opener: the app registry rejects People as an
external URL.

`pubky-social-specs@1.0.0` builds each follow record and supplies deletion paths.
Following writes `/pub/social/v1/follows/{public-key}.json`. Unfollowing removes
both the legacy copy and the v1 copy using the library's migration-aware paths.
Repeated follow is idempotent when either copy already exists.

Gike opens People without signing in or reading credentials. Confirming a follow
restores previously approved Pubky access or requests only:

```
/pub/social/v1/follows/:rw
/pub/pubky.app/follows/:rw
```

The grant is bound to a saved Pubky identity when present. Cancelling or declining
approval keeps any existing authorization usable and public browsing available. A successful upgrade replaces and retires the
old grant. No profile editing, card writing, private messages, root key, or
unrelated storage access is requested. Browsing stays inside the app; Passport
may open separately to approve identity/storage authorization.

## Boundaries and failure behavior

- Nexus is a search provider, not cryptographic proof of profile contents.
  Gike does not label its profile data as independently author-verified.
- Requests have a deadline and a 1 MiB streamed-body cap. Returned IDs are
  validated, display text is made inert, and executable/credential-bearing links
  are omitted. Links are displayed rather than automatically fetched/executed.
- HTTP errors and rate limits appear in the TUI. Failed first-page searches can
  use a bounded local public-profile cache, clearly labelled as a cached copy.
- Relationship state changes in the view only after the homeserver operation
  returns. The UI explains that Nexus may update later. Partial unfollow failure
  is not reported as success; retry checks which copies still exist.
- Search is prefix-based. Recommendations are the index's recommendations,
  not a Gike guarantee of authenticity or safety.
- Avatars are not rendered in the terminal. Posts, feeds, publishing, tags as
  actions, collections and notifications are not implemented by this change.
- Card editing still delegates to mypubky. This native people adapter establishes
  the integration pattern for bringing more existing Pubky functionality inside
  Gike without inventing incompatible records.

## Verification

Automated tests cover request contracts, result hydration, pagination inputs,
profile parsing, body limits/rate limits, cached fallback, official follow bytes,
legacy/v1 unfollow, permission escalation, preserving a session after declining
permissions, and the keyboard path People → Search → Profile → Confirm follow.
That keyboard test asserts that the browser opener is never called.

Live, read-only checks also passed against production Nexus:

- `search John` returned public profiles through Gike's actual adapter.
- `scripts/people-live.ts` used the real API and real OpenTUI renderer to search
  and open a profile, asserting no browser launch, sign-in or public writes.

Run the read-only live UI check with `bun scripts/people-live.ts`. Real follow
writes have not been tested against the user's identity; the automated suite
uses test storage so developing Gike does not change someone's social graph.
