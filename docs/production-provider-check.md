# Production provider check — 2026-12-10 CST

Read-only checks against the public deployment passed:

| Request                                                | Result                                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET https://pubky.app`                                | HTTP 200; public page advertises `https://homeserver.pubky.app`, `https://homegate.pubky.app` and `https://passport.pubky.app` |
| `GET https://homegate.pubky.app/sms_verification/info` | HTTP 200                                                                                                                       |
| `GET https://homegate.pubky.app/ln_verification/info`  | HTTP 200; advertised verification amount 1000 sats                                                                             |

The routes match the official app's Homegate API implementation on its `dev`
branch. The provider is available from this environment; this does not prove an
individual phone number or invitation will be admitted. No SMS, Google/Apple ID
token, payment, signup POST or new production identity was sent/created.

A production registration run still requires a provider-issued invitation or
user-completed provider verification. The user was asked to supply an invitation
through the TUI, so the account test can use a separate identity. Their current
identity is not a substitute test account and remains untouched.

Repeat the GET-only check with `bun run check:provider`. This command deliberately
has no registration or payment operation.

Sources: [official Homegate routes](https://github.com/pubky/pubky-app/blob/dev/src/core/services/homegate/homegate.api.ts),
[public deployment](https://pubky.app/).
