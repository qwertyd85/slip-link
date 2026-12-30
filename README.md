# SlipLink · 方案 B（方案 A + 访问密码 + 二维码 + 统计升级）

在方案 A 的基础上，再加 3 个功能。纯前端、零依赖，静态托管即可运行。

## 本方案的功能清单

**来自方案 A（4 个）**

| 功能 | 说明 | 在哪里 |
|------|------|--------|
| ① 有效期 | 1 分钟 / 1 小时 / 1 天 / 7 天 / 30 天；到期后显示「短链已过期」 | 生成表单 → 有效期 |
| ② 启用 / 停用 | 一键停用（数据保留）；停用期间显示「短链已停用」 | 列表 → 停用 / 启用 |
| ③ 备注 | 给短链起中文名，列表显示，可改可清 | 生成表单 → 备注；列表 → 改备注 |
| ⑤ 导出 / 导入备份 | 把短链 + 点击记录导出为 JSON，可导入还原（覆盖当前浏览器数据） | 列表上方 → 导出备份 / 导入备份 |

**方案 B 新增（3 个）**

| 功能 | 说明 | 在哪里 |
|------|------|--------|
| ⑥ 访问密码 | 生成时可选设密码；访问短链时先显示「此短链受密码保护」，输对才跳转；密码错误有提示且不记录点击 | 生成表单 → 访问密码 |
| ⑦ 二维码 | 列表点「二维码」，弹窗展示短链二维码（用手机扫码就能打开），还可「下载二维码」PNG | 列表 → 二维码 |
| ⑨ 统计升级 | 统计弹窗新增：高峰时段 + 最活跃星期 2 个 KPI、24 小时时段分布图、星期×时段热力图、设备分布（桌面端/移动端/平板） | 列表 → 统计 |

**顺手的配套改动**：列表状态列（正常/已停用/已过期）、密码锁标记「🔒 密码保护」、备注显示、Supabase SQL 更新（新增 `pwd_hash` 列 + update 策略，可重复执行）。

## 文件说明

```
index.html            页面（新增密码输入框、二维码弹窗等）
assets/app.js         全部业务逻辑
assets/app.css        样式
assets/qrcode.min.js  二维码生成库（qrcodejs，已放本地，离线可用）
supabase-schema.sql   Supabase 建表 / 升级脚本（本地模式可忽略）
README.md             本说明
```

## 怎么运行

最简单的办法：直接双击 `index.html`。

更推荐：

```bash
cd SlipLink-方案B
python -m http.server 8000
# 浏览器打开 http://127.0.0.1:8000
```

默认使用「浏览器本地」存储（localStorage 的 `slip.links` / `slip.clicks`），无需配置。

可选 Supabase：在「数据源设置」切过去之前，先在 Supabase 的 SQL Editor 中**整段执行** `supabase-schema.sql`（旧表直接重跑：会补齐 `note` / `enabled` / `expires_at` / `pwd_hash` 列，并重置策略、补上 update 策略），再填 Project URL + anon public key。

## 部署到 GitHub Pages + 连 Supabase

1. **建库**：Supabase 新建项目 → SQL Editor 整段执行 `supabase-schema.sql` → 到 Project Settings → API 复制 **Project URL** 和 **anon public** key。
2. **写默认配置**（推荐）：打开 [assets/app.js](file:///f:/计算机课设/SlipLink-方案B/assets/app.js) 顶部，把 `DEFAULT_SB` 的 `url` / `key` 填上刚才的两个值。这样任何人打开 Pages 页面都默认连 Supabase，不用每人手动设置；留空则默认本地存储。
3. **推仓库**：把整个目录推到 GitHub（`index.html` 在仓库根目录）。
4. **开 Pages**：仓库 Settings → Pages → Source 选 `Deploy from a branch` → 分支 `main`、目录 `/ (root)` → Save。
5. **访问**：等一两分钟，打开 `https://<用户名>.github.io/<仓库名>/`，右上角徽标应显示 `Supabase · xxx.supabase.co`。

注意：

- 短链是 hash 路由 `https://<用户名>.github.io/<仓库名>/#code`，GitHub Pages 不需要配 404 重写，刷新也不会 404。
- 免费账号的 Pages 需要仓库为 **public**；页面里的 anon key 本来就是公开的，安全靠 RLS——当前 SQL 是「人人可读写」的演示策略，答辩后建议收紧成登录用户才能增删。
- 必须走 https（Pages 默认就是），否则 `crypto.subtle` 不可用，密码哈希会退化。
- 若不在代码里写死默认值，每个浏览器打开都要在「数据源设置」里手填一次（配置存在该浏览器的 localStorage）。
- 页面在 `https://` 下直连 `https://xxx.supabase.co/rest/v1/...`，Supabase 默认允许跨域，无需额外配置 CORS。


## 答辩演示流程（约 3 分钟）

1. 生成一条短链：填备注「课程群」、有效期「1 小时」、访问密码 `abc123` → 列表显示备注、🔒 密码保护、状态「正常」
2. 点「统计」→ 看新增的 6 个 KPI（含高峰时段、最活跃星期）、24 小时分布图、星期×时段热力图、设备分布
3. 点「二维码」→ 弹窗出二维码，可下载 PNG；用手机扫码能打开（如果暴露到局域网）
4. 打开这条短链 → 出现「此短链受密码保护」→ 输错密码提示「密码不正确，请重试」→ 输 `abc123` → 跳转
5. 点「停用」→ 打开短链显示「短链已停用」；再「启用」恢复
6. 有效期选「1 分钟（演示用）」→ 约 1 分钟后打开 → 显示「短链已过期」
7. 「导出备份」→ 清空后「导入备份」→ 数据恢复

## 答辩时值得主动说的一句

> 这是**纯前端**实现：密码只是把输入做 SHA-256 后存在 localStorage（或 Supabase 的 pwd_hash 列）里，懂技术的人看源码或改本地存储就能绕过；它防的是"随手点开的人"，不是真正的安全。生产环境必须把校验放到后端。我清楚这个边界。

## 代码改动点（老师问“你改了哪里”）

- `SQL`：`links` 加 `pwd_hash` 列；补 `update` 策略；SQL 可重复执行
- `hashPassword()`：用 `crypto.subtle.digest('SHA-256')` 计算密码哈希（非安全上下文自动退化为 FNV 双哈希）
- `runRedirect()`：加载短链后依次检查：停用 → 过期 → 是否需要密码 → 才跳转
- `handlePasswordSubmit()` / `splashPasswordForm`：密码验证表单（错误提示、错误不记点击）
- `openQr()` / `downloadQr()`：二维码弹窗，`new QRCode(...)` 生成 canvas，可下载 PNG
- `openStats()`：新增 `hours`（24 小时计数）、`heat[7][24]`（星期×时段热力）、`devices`（设备分布）、`peakHour` / `busiestWeek`
- 其余同方案 A：`db.updateLink()`、`isExpired()`、`linkStatus()`、`renderLinks()`、`handleCreate()`、`exportBackup()` / `importBackup()`
