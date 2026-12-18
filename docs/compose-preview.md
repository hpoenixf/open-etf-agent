# Prebuilt Workspace preview / 预构建工作台试用

This is an offline **synthetic-data tryout**, not a deployment. Use Docker Engine 28+ and
Compose v2.24.4+ with `--wait`. It needs neither a host Node installation nor a model key.
The two Compose files reuse the source trial's PostgreSQL service, non-root Workspace,
loopback publication (`127.0.0.1:19876`), and isolated disposable volumes. The preview
overlay only removes the source build and selects a previously verified image.

试用只用仓内合成材料，不需要本机 Node、模型密钥或现有数据库。默认只监听本机，
不发布数据库端口。开放给公网、接入正式持仓或替换生产部署不在范围内。
不要把 Compose 连接到远程 Docker 上下文做本机试用。

## Use a verified preview bundle / 使用已经验收的制品

A preview must identify its exact GitHub release tag, commit, image digest or archive SHA-256,
tested Linux platform, and the passing Compose run. A source release **by itself** is not an
image release. Check the actual assets or a verified registry digest before using this path.
**Do not use an unqualified `latest` tag.**

For a verified archive, extract the release bundle into a new directory, check its published
checksum (Linux: `sha256sum -c SHA256SUMS`; macOS: `shasum -a 256 -c SHA256SUMS`),
and load the image with `docker load --input workspace.tar.gz`. For a registered image,
the verified release bundle's `preview.env` must name it by `@sha256:...`, not a mutable tag.

Run the same command from the bundle directory for either path:

```sh
docker compose --env-file preview.env -f compose.yaml -f compose.preview.yaml up --no-build --wait
```

Open [http://127.0.0.1:19876](http://127.0.0.1:19876), try the bundled Alpha ETF fee example,
and check that the cited report opens. Stop with the same Compose arguments followed by
`down` to keep your local preview data. Add `--volumes` only to discard this preview's data.
The first run can pull the pinned PostgreSQL image. A build or an install on the host is not
part of this path. The source Compose trial continues to work from a source checkout
when no prebuilt preview has been published.

## Maintainer gate / 维护者验收

- Build only from the reviewed GitHub release commit. Resolve the tag back to that commit,
  check the release and version files agree, and identify the candidate with its source SHA.
  The CI log reports the built platform, real archive size and ready time.
- Reload the image, start the bundle without a build, confirm the image ID matches, verify
  offline report publication and Host/Origin rejection, then restart and read back the same
  Run and report bytes. Verify the exact base images and the limited PostgreSQL role.
- Publish only reviewed preview bytes using the existing release identity and an explicit
  release decision. The Compose validation workflow itself has no registry write access.
  A registry reference is usable by readers only after an anonymous pull by digest succeeds
  from a clean Docker environment. Do not replace a published checksum or image digest.
- Record only the platform actually validated. This workflow checks Linux amd64 on GitHub
  Actions; platform and timing for any published archive must come from its own build.
  Preview-only artifacts never trigger a production deployment.
