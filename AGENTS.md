# AGENTS.md: installing and verifying T3 Tots

Non-Grok agents follow this file to install and verify. For a host-specific step, use the column for your app in `skills/t3-reference/SKILL.md` "Host table". The skills are in `skills/`; follow `skills/t3-tots-rules/SKILL.md` throughout.

## Rules
- Install only after the user's yes. Never print, copy or overwrite the `token` file or `listen.json` (it holds the user's webhook URL and key), and never open T3 Code's `secrets/` or any auth, token or credential file.
- Who may answer a thread's question or approval (`t3ctl answer`), and when delegated mode applies: `skills/t3-tots-rules/SKILL.md`, "Decisions".
- Install from a **tag**, never from `main`: a release, a checkout of the tag, or `https://raw.githubusercontent.com/Deepusleepy/t3-tots/<tag>/<path>`. Download the release with `gh release download <tag> -R Deepusleepy/t3-tots --archive tar.gz`, or one file with `gh api "repos/Deepusleepy/t3-tots/contents/<path>?ref=<tag>" -H "Accept: application/vnd.github.raw"`.
- Check every file's SHA-256 against `manifest.json` from the same tag **before** moving it into place. On any mismatch install nothing and report `HASH_MISMATCH <path>`.
- Files are stored byte-exact (`.gitattributes`: `* -text`). The `.cmd` wrappers have CRLF line endings on purpose.

## Tools
Tools folder: `~/t3-tots` (Windows `%USERPROFILE%\t3-tots`) unless the user picked another one. It is flat: copy each `manifest.json` entry with `"kind": "tool"` whose `targets` include the computer's OS from its repo `path` to `<tools folder>/<dest>`. For example `tools/t3ctl` goes to `t3ctl`, `tools/windows/t3ctl.cmd` to `t3ctl.cmd`, `tools/cleanup/scan.py` to `cleanup/scan.py`.

| Target | Installed files |
|---|---|
| macOS | `t3q.py`, `t3ctl`, `t3listen`, `thread-match.js`, `export.js`, `survey.js`, `cleanup/scan.py`, `cleanup/make_report.py`, `report/report.py`, `t3ui`, `ui-dump.applescript`, `ui-menuitem.applescript`, `ui-model.applescript`, `ui-press.applescript`, `ui-type.applescript` |
| Linux | `t3q.py`, `t3ctl`, `t3listen`, `thread-match.js`, `export.js`, `survey.js`, `cleanup/scan.py`, `cleanup/make_report.py`, `report/report.py` |
| Windows | `t3q.py`, `t3ctl`, `t3ctl.cmd`, `t3listen`, `t3listen.cmd`, `thread-match.js`, `export.js`, `survey.js`, `cleanup/scan.py`, `cleanup/make_report.py`, `report/report.py` |

Then run `chmod +x t3ctl t3listen` on macOS and Linux (on macOS also `chmod +x t3ui`), and put the release's `manifest.json` and the tag (in `VERSION`) in the tools folder. Never touch the `token`, `listen.json` or other data files already there.

Hash each installed file and compare with its manifest `sha256`: macOS `shasum -a 256 <file>`, Linux `sha256sum <file>`, Windows `(Get-FileHash -Algorithm SHA256 <file>).Hash.ToLower()`. Then, from the tools folder:
- `python3 t3q.py health` (Windows `py -3 t3q.py health`) prints the T3 server state, or `NO_T3_DATA`.
- `node t3ctl` with no arguments prints usage; `node t3ctl projects` needs the token.
- `node t3listen --dry-run --once --timeout 5` connects and prints any open questions (exit 2 = none). Don't run `t3listen install` unless the user asked for phone answers and `listen.json` exists.

## Skills
From the repo checkout or unpacked release: `node tools/t3ctl skills install --to <the agent's skills folder> --dry-run`, then without `--dry-run` after the user's yes (folders per agent are in the README). It checks every file against `manifest.json`, installs only missing or changed skills, and keeps skills the user edited unless `--force`.

## Status words
The scripts print status words instead of stack traces. What each means and the next step: `skills/t3-tots-rules/SKILL.md`, "Status words".

## OpenBot setup
An OpenBot agent runs on the OpenBot host. Install there.

1. Install the tools to `~/t3-tots` from a release tag, as "Tools" above says.
2. Install the skills into the agent workspace: `node t3ctl skills install --from <release folder> --to <workspace>/.agents/skills`. The release folder is the checkout or unpacked release, the same one the tools came from. OpenBot lists that folder with no restart. OpenBot's own GitHub skill link install takes one skill at a time, so use `t3ctl skills install` for the whole suite.
3. Save the note "T3 Tots host: OpenBot" with the `remember` tool and `inclusion: "essential"`, so it is in every prompt. The host table's OpenBot column is what the skills use.
4. Connect T3's own MCP after the user's yes. In T3 Code open the environment's menu and choose **Copy MCP URL**, then save that URL with the `save_mcp_server` tool, `transport: "http"` and a name that is not `openbot` or `openbot_browser`. OpenBot signs in over OAuth and the user approves the sign-in card. `list_mcp_servers` must show it.
5. Token, after the user's own yes (skills/t3-tots-rules/SKILL.md, "Token"). `t3ctl` needs the `token` file next to it, and every `t3ctl` command stops with `NO_TOKEN` without it.
6. Verify: `node t3ctl projects` prints the projects, and `python3 t3q.py health` prints the T3 server state.

OpenBot has no cloud agent, so t3-handoff stays a Grok Bot step. `t3listen` cannot feed an OpenBot webhook routine; phone answers in OpenBot are a scheduled poll, see skills/t3-phone-answers/SKILL.md, "OpenBot phone routine".

## Updating
Check the latest release with `gh release view -R Deepusleepy/t3-tots`. Follow "Checking a computer" in t3-install-tools on every accessible T3 computer even when VERSION already matches. From the verified release root run `node tools/t3ctl computer check --tools "<tools folder>"`. Show the release notes, differences, local edits and offline computers. Only after approval run `node tools/t3ctl computer update --tools "<tools folder>"` where needed, then check again. Keep edits and report exceptions. Record running listener settings before changing tools, reinstall any running listener with its previous `--approvals` and `--allow-remote` settings and confirm it restarted. Keep unfinished computers pending for the next check.
