# RIP-0011 · Sign in inside Apple VMs

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Product |
| Created | 2026-12-14 |
| Scope | Personal goal runs on Apple Silicon |

**Decision under review.** Let the Mac owner sign in once per provider through the official CLI in an Apple VM. Keep the CLI in the VM. Let it manage its own login and renew it when the provider permits. Never import the Mac's CLI folders or Keychain.

## Implementation update

The [System dashboard](../../apps/web/src/components/AgentSettings.tsx) now starts the [official sign-in flow](../../apps/server/src/apple/accounts.ts). [Paired VMs](../../apps/server/src/apple/environment.ts) separate the signed-in CLI from the project. Tests cover real VM browser handoff with a test opener, simulated callback traffic, the account state transitions and project execution between VMs. Real provider approval, renewal and model output still require live account verification. See the [operator guide](../goal-workflows.md#sign-in-for-goal-runs).

## Starting point before the implementation

The [gateway](../../apps/server/src/apple/gateway.ts) previously checked server environment variables before launching Claude or Antigravity. The [guest](../../apps/server/src/apple/guest.cjs) selected Gemini API key mode for Antigravity. A browser login alone could not enable either provider.

I tested Apple Container 1.7.1 on an Apple Silicon Mac with Claude Code 2.1.296 and Antigravity 1.5.30. The VMs ran as the unprivileged project user with networking disabled. No account was authorized. All temporary storage was deleted.

| Probe | Observation |
| --- | --- |
| Start the CLI's login command without a browser | Both CLIs offered a URL and a one-time authorization code prompt. |
| Supply a test browser opener to each CLI | Both requested a localhost redirect with a state parameter and PKCE challenge. Both guest listeners accepted a TCP connection. The matching ports were available on the Mac. No authorization response was sent. |
| Check provider hostnames through Rodeo's HTTPS proxy | TLS worked for the six tested sign-in and API hosts. Account exchange and model calls remain untested. |
| Restart with an [Apple named volume](https://github.com/apple/container/blob/main/docs/volumes.md) | A test file survived. A scratch file outside the volume disappeared. The next VM could read the test file even with a read-only mount. |
| Run Claude with a dedicated configuration directory | The CLI used the volume for configuration. [Claude Code documents](https://code.claude.com/docs/en/authentication) persistent container login and eventual expiry. |
| Run Antigravity with a guest keyring | The stock image lacks a Secret Service provider. The CLI reported a file fallback. In a test image with GNOME Keyring, the CLI queried Secret Service and a second VM reopened a synthetic keyring item. A real [Google sign-in](https://antigravity.google/docs/install/?tab=cli) still needs testing. |

## Proposed experience

1. In [System → Agents](../../apps/web/src/components/AgentSettings.tsx), choose **Connect in VM**. Start a clean VM with only that provider's profile. Give it no repository, project tools or investigation access.
2. Run the official interactive login command. Open the provider's sign-in page on the Mac. Try a short-lived loopback connection to the CLI's own callback listener. The CLI must own the sign-in, exchange and storage. Keep URLs, codes and credentials out of Rodeo's logs, database and transcripts. Close the connection on completion, cancellation or timeout.
3. Reopen the profile in a fresh VM. Require the CLI's status check and a small, user-authorized model request before displaying **Connected**. Keep API billing a separate explicit choice.
4. Allow one writer per profile, including during renewal. Pause only the affected provider when sign-in expires. Offer **Reconnect** and the CLI's own logout command. Never switch to a host process or a paid API key automatically.

## Security decision still open

**A profile mounted in an unrestricted work VM is exposed to project code.** Read-only access prevents modifications but still allows copying. A writable profile can also preserve untrusted settings across projects. An unlocked keyring accessible to that same user has a similar problem. A separate profile protects the Mac's existing session but the new session still carries account authority.

For untrusted projects, test a dedicated VM for the signed-in CLI and a disposable VM for project files and commands. Only the latter gets public web access. Limit the CLI VM to provider traffic and the work VM's tools. Verify that project-controlled instructions cannot invoke local commands in the signed-in VM or read its profile. If a provider cannot enforce that separation, leave browser login unavailable for unattended untrusted runs.

Keep sign-in within each official client. [Anthropic's credential rules](https://code.claude.com/docs/en/legal-and-compliance) rule out collecting or brokering Claude subscription tokens in Rodeo.

## What would establish readiness

- Complete actual browser approval for each provider and a small request after destroying and recreating the VM, without entering a long-lived token.
- Confirm renewal across a restart, a cancelled login, a simultaneous run, expiry and logout. Verify the Mac's original session stays signed in.
- Test that project commands cannot read the profile, query its unlocked keyring, modify future sessions or reach the Mac. Run these checks again after CLI upgrades.
