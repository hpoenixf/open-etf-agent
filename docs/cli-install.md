# Verified Fundlix CLI installation preview

**Not a public download yet.** The
[official v1.5.0 asset list](https://github.com/hpoenixf/fundlix/releases/expanded_assets/v1.5.0)
contains only GitHub's generated source archives. Those are not prebuilt
Fundlix packages. The ordinary [source-checkout Quickstart](../README.md#quickstart)
is the published install path today.

This preview targets Linux x86-64 with Bash, GNU tar/coreutils and Node.js
26.15.1. It installs under a user-owned, versioned directory. It does not need
`sudo`, create a system service, install Node, edit shell profiles, or activate a
release automatically. It does not start a Workspace, require a model key, or
connect to a database during installation.

## Package and verify

Maintainers can pass a verified output directory from
[`build-open-release.sh`](../scripts/deploy/build-open-release.sh) to
[`stage-cli-download.sh`](../scripts/deploy/stage-cli-download.sh). It copies
the exact reviewed bytes to `fundlix-linux-x64.tar.gz` and writes their
`SHA256SUMS`. The package contains the prebuilt runtime and its locked runtime
dependencies, not another source clone or an npm registry package. The
[installer](../install.sh) uses those files with `--from-local`; the
[smoke test](../scripts/ci/cli-install-smoke.sh) describes the complete offline
proof. No upload is performed by either staging or testing.

A public HTTPS install needs both assets on the **same exact GitHub release**.
The installer downloads only those names from that fixed tag, never substitutes
`latest` or a source snapshot, verifies the manifest before extraction and
checks the embedded version/platform receipt. The SHA-256 check detects
mismatched bytes; it is not an independent signing system. Trust the official
release channel. After the assets are uploaded, verify both public URLs from a
fresh environment and run the offline smoke before advertising a copyable
public command. No npm registry, GitHub Packages or container publication is
configured by this preview.

## Install from a release that lists both assets

Use a tag whose Release displays both `fundlix-linux-x64.tar.gz` and
`SHA256SUMS`. Replace the example version below with that exact tag. If the
assets are absent, stop and use the source quickstart; do not use a source
archive as a substitute.

```sh
version=vMAJOR.MINOR.PATCH
curl -fL --proto '=https' "https://raw.githubusercontent.com/hpoenixf/fundlix/${version}/install.sh" -o install.sh
# Read the pinned installer before running it.
bash install.sh --version "$version"
```

Run the installed launcher's `agent --help` and `research --help` to discover
its supported entry points. The local installer does not upgrade a hosted
Workspace or its scheduled worker. See [deployment and recovery](deployment-recovery.md)
for the separate hosted acceptance conditions.

## Run, upgrade or remove

Use the absolute launcher printed by the installer. It supports `agent`
(the offline demo), `research` (inspect with `--help` first) and `cashfloor`.
By default it lives under `~/.local/share/fundlix/vVERSION/bin/fundlix` (or
`$XDG_DATA_HOME/fundlix`). Outputs belong in your separate working directory,
not the install directory. To type `fundlix` without a path, add that version's
`bin` directory to PATH yourself; the preview does not change it for you.

Install another explicit version alongside the old one and run its own
launcher. Reinstalling the same version does not overwrite any files. To
uninstall, remove only the chosen version's install directory; your Projects,
database, configuration and reports stored elsewhere are unchanged. There is
no shared launcher or PATH entry to undo.

The design borrows version pinning and user-space install paths from
[uv](https://docs.astral.sh/uv/getting-started/installation/), checksum-first
downloads from [mise](https://mise.jdx.dev/mise-cookbook/docker.html), and
no automatic PATH changes from [pnpm](https://pnpm.io/installation).

## 中文

当前 v1.5.0 的公开 Assets 只有源码包，不能当成免构建版本安装。先用
[源码 Quickstart](../README.zh-CN.md#quickstart)。预览流程面向 Linux x86-64，
使用已装的 Node.js 26.15.1，将已校验的归档放在用户目录下的独立版本目录。
不需要 sudo，不修改 PATH、数据库或已有项目。

维护者先从已验收归档生成一对同版本的预构建文件和 SHA-256 清单。发布前用
本地包实测离线 Agent 和原报告回读；等这两个文件确实出现在同一个正式 tag
的 Assets，再实测 HTTPS 下载并补公开命令。升级是另装新版本，旧版保留；卸载
仅移除对应安装目录，另外存储的研究数据不受影响。
