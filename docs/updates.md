# GitCanvas 发布

首版 v0.1.1 需手动将 DMG 中的应用复制到「应用程序」。以后从设置的「关于与更新」检查正式版。启动检查间隔 24 小时，跳过某个版本后仍可手动检查。更新包仅用于 Apple Silicon Mac。普通开发打包不要求发布密钥。

## 发布步骤

1. 在 main 完成功能和测试，更新 RELEASE.md，提交所有相关改动。
2. 运行 `pnpm release patch`（也支持 minor、major）。命令会修改四处版本、提交版本号，并同时推送 main 和版本标签。请先核对本地未推送的提交。
3. 在 Actions 查看 Release GitCanvas。工作流会验证标签与版本、构建 DMG、校验更新包签名和版本、上传附件并发布。检查 `https://github.com/aoldiot/gitcanvas/releases/latest/download/latest.json` 和上一版本的手动更新。

签名私钥使用仓库 Secret TAURI_SIGNING_PRIVATE_KEY。离线备份私钥，严禁提交到 Git。更新公钥固化在已安装的客户端，丢失私钥将导致旧客户端无法验证新包。仅允许可信维护者推送发布标签。macOS 当前使用 ad hoc 签名，尚未接入 Developer ID 和公证。

若推送失败，本地提交与标签仍存在。检查远程状态后重新推送同一提交和标签，避免重复升版。若 Actions 失败，先核对日志和 Releases 草稿，确认没有已公开的同版本，再重试。已公开版本的修复应使用更高版本号。

在 Actions 中手动运行 Release GitCanvas 可验证构建和签名。手动运行不发布文件，仅推送版本标签时发布。
