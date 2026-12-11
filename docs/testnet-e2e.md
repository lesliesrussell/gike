# Real-service TUI acceptance

Completed 2026-12-10 CST against official Pubky 0.20.0 services. This was not a
mocked homeserver test. The harness drives the TUI through OpenTUI's headless
keyboard renderer, then independently checks stored bytes using the real SDK.

## Verified workflow

1. **Signup:** paste a direct-signup invitation into the native wizard, create a
   fresh identity, register it with the local homeserver, and store its root key
   in a uniquely named OS secure-store entry.
2. **Publish:** enter name/bio/email, stage real PNG avatar/background files,
   enable donations with a valid testnet Bitcoin receiver, review and save.
   The real signer/relay/SDK grant exchange completes without a browser.
   Read the resulting profile, mypubky settings, image bytes and Paykit receiver
   from the local homeserver and compare them with the input.
3. **Read:** open the published card inside the TUI without a search index; verify
   its email appears from the existing mypubky document.
4. **Recover:** export an encrypted SDK recovery file using hidden passphrase
   screens, then import it through a second fresh TUI profile and separate OS
   secure-store entry. Verify the recovered public identity is the original key.
5. **Back up:** seed a private binary note, run the full-storage backup through
   the TUI, choose/confirm a hidden backup passphrase, and verify six public/private
   files and the encrypted manifest. Confirm the
   temporary backup grant is revoked and not stored in the credential vault.
6. **Restore:** deliberately delete the local test identity's shared profile and
   private note, unlock and restore through the TUI's integrity/review/approval screens,
   and independently verify the profile and exact private payload return.
   Confirm the temporary write grant is revoked.
7. **Restart:** instantiate a fresh scoped client and restore its saved profile
   grant without external approval or a browser.

All seven stages passed. The final automated suite also passed: 56 tests,
299 assertions, plus `bun run check`.

## Repeating it

Run an official **static** `pubky-testnet` v0.20.0 instance with its temporary
PostgreSQL database. Follow the upstream testnet's database setup instructions;
`TEST_PUBKY_CONNECTION_STRING` can point at an isolated PostgreSQL server.
The SDK expects the standard local testnet ports: routing relay 15411, approval
relay 15412, homeserver 6286/6287 and admin 6288. The deterministic **homeserver**
key is part of the official static testnet; every user identity is newly generated.

Then, from this repository:

```sh
bun run test:e2e
```

The harness hardcodes `Pubky.testnet("localhost")`, a local approval relay and
an unindexed local people adapter. It injects those dependencies into the TUI,
refuses browser/contact-app handoffs, and uses an isolated SQLite directory and
uniquely named OS credential entries. It removes its test keys and directory in
`finally`. It does not start or stop a developer's existing testnet automatically.

For this acceptance, PostgreSQL, the homeserver and approval relay used loopback
listeners and a fresh temporary database. The upstream routing relay retains its
own listener defaults. No production signup token, identity, data path, private
key or receiving address was used. The testnet and temporary PostgreSQL instance
were stopped after verification. No ongoing watcher or test services are required.

## Scope

This proves the implemented TUI flows against the local protocol implementation.
It does not prove a particular production provider will issue an invitation, or
that hosted Passport recovery formats/provider admission policies are identical.
Production-user mutation tests remain deliberately separate from this acceptance.

The updated acceptance also passed after adding encrypted archives, persistent
drafts, remembered menu selection and the media picker. `bun run test:e2e:local`
now provisions the temporary database/testnet itself when development prerequisites
are installed. All seven stages passed again; its cleanup trap stopped the test
services and removed their temporary data. No production signup was attempted.
