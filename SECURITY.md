# Reporting a security issue in Kodu

**[Report a vulnerability privately on GitHub](https://github.com/umamidayo/kodu/security/advisories/new)**

If you think a bug could expose private data, change files without permission or run an unexpected command, please report it privately. If you're unsure whether it affects security, use the private form.

## Send a report

1. Sign in to GitHub and open the [private report form](https://github.com/umamidayo/kodu/security/advisories/new). You can also open Kodu's [Security tab](https://github.com/umamidayo/kodu/security) and choose **Report a vulnerability**.
2. Give the report a short title and describe the impact. Include as much of the information below as you have.
3. Choose **Submit report**. Use the private advisory thread for questions, updates and disclosure coordination.

Please keep sensitive details out of public issues, pull requests and discussions. For ordinary bugs and feature requests, use [GitHub Issues](https://github.com/umamidayo/kodu/issues).

## What helps us investigate

- **Affected version** — Find the Kodu version in **Settings → About**. For a source build, include the commit if known.
- **Environment** — Include your Windows version and any relevant provider, CLI, shell or workspace settings.
- **Steps to reproduce** — Describe the smallest example that demonstrates the problem, what you expected and what happened. Mention any prompts you approved or declined.
- **Impact** — Explain who could be affected, what access is needed and what data or actions are at risk.

Use a disposable project and test accounts you control. Remove credentials, tokens, private source code and personal information from logs, screenshots and sample files. If a secret was exposed, revoke or rotate it with the provider.

## Coordinating a fix

Please give maintainers time to investigate and coordinate a fix before publishing details. If you would like credit, include your preferred name or GitHub handle in the report.

Check [release notes](CHANGELOG.md) for fixes and use **Settings → About → Check for updates** to install the latest release. If you only observed the issue on an older version, please still report it.
