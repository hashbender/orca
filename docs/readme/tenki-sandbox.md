# Tenki sandbox recipe

Orca's `tenki-sandbox` environment recipe creates one Tenki sandbox per workspace, checks out the
selected Git commit inside it, and connects through Orca's existing SSH runtime.

## Prerequisites

- Run Orca on macOS or Linux. Tenki CLI v1.3 has no supported native Windows distribution; the
  recipe fails before allocation on Windows. A WSL bridge is not included yet.
- Install Tenki CLI v1.3 or newer and authenticate it locally.
- Install system OpenSSH. Orca uses the certificate and proxy command returned by Tenki.
- Use a public HTTPS Git remote. Portless SCP-style and `ssh://git@...` remotes are converted to
  HTTPS. SSH remotes with explicit ports must be replaced with their public HTTPS clone URL. Private
  repository credentials are intentionally excluded from this first integration.

Provider authentication stays in Tenki's local config. The recipe passes only a narrow environment
allowlist to the Tenki CLI and persists only the sandbox UUID plus a public SSH certificate copy.
Allocation journals live under `~/.orca/tenki-sessions/<uuid>/allocation.json`; interrupted creates
are terminated by exact UUID before the next create. Orca acknowledges ownership only after its
runtime record is durable; persisted runtimes are reconciled before orphan recovery. A cleanup
failure keeps that journal and prints the full UUID for manual recovery with
`tenki sandbox terminate <uuid>`.

## Configuration

Defaults are 4 CPUs, 8 GiB RAM, 50 GiB disk, an eight-hour maximum duration, and seven-day paused
retention. Override them before starting Orca when needed:

| Variable                     | Purpose                        |
| ---------------------------- | ------------------------------ |
| `TENKI_ORCA_CPU`             | CPU count                      |
| `TENKI_ORCA_MEMORY_MB`       | Memory in MiB                  |
| `TENKI_ORCA_DISK_SIZE_GB`    | Root disk in GiB               |
| `TENKI_ORCA_MAX_DURATION`    | Session duration such as `4h`  |
| `TENKI_ORCA_PAUSE_RETENTION` | Paused retention such as `72h` |
| `TENKI_ORCA_TEMPLATE`        | Typed template spec name or ID |
| `TENKI_ORCA_SNAPSHOT`        | Snapshot ID                    |
| `TENKI_ORCA_IMAGE`           | Registry image reference       |
| `TENKI_ORCA_POLICY`          | Tenki policy name              |
| `TENKI_ORCA_COMMAND`         | Tenki executable path          |

Set at most one of template, snapshot, or image.

## Validate

```sh
pnpm run build:cli
pnpm exec orca vm recipe doctor tenki-sandbox --repo-path . --json
pnpm exec orca vm recipe doctor tenki-sandbox --repo-path . --provision --json
```

The live doctor creates and then terminates a paid sandbox. A normal workspace can be suspended,
resumed with a refreshed SSH certificate, and destroyed from Orca. Cleanup always targets the exact
sandbox UUID; it never removes sessions by tag or name.

The workspace picker reads recipes from the project's primary checkout. Until this branch is merged,
validate it with doctor or register this worktree as a separate Orca project.
