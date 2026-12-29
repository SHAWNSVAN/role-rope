# Map

- `skills/rope-go/scripts/delivery-gate.mjs` 的 `resolveRepo`/`loadConfig` 在主线将 Git 检出、配置与证据绑在同一路径。
- `skills/rope-init/scripts/prepare-worktree-brief.mjs` 提供发行安装入口；总仓 `src/prepare-worktree-brief.mjs` 提供本地编排入口，S3 核对接线归属。
- `.rope/routes.md` 的宿主管理 worktree 与 `node --test tests/*.test.mjs` 可用于候选验证。
- `02d198d` 的反例由 `/tmp/indep-02d198d/` 旧夹具复现。归档不是验收依赖；E1–E4 在新夹具中独立重建问题。
