# 部署指南

> 目标：让简历上那条链接点开就能玩。
> 结论先说：**QQ 邮箱不是障碍**，真正卡住的通常是「验证邮件」和「国内访问」。

---

## 当前线上状态（2026-12-05）

| 项 | 值 |
| --- | --- |
| 生产地址 | https://www.wangsheng.tech （apex 308 跳 www） |
| 平台 | Vercel · 团队 `zhixing5` · 项目 `wangsheng-agent` |
| 域名 | `wangsheng.tech`，阿里云注册，A 记录 `216.198.79.1`，`www` CNAME 到 `fc259ebf72cc4de1.vercel-dns-017.com` |
| 环境变量 | `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL`（Vercel 后台，Production） |
| 实测 | 首轮 1,051 tok · ¥0.0022 · 0.64s（国内直连可开，无需代理） |

### 怎么更新线上（重点：目前是手动传包）

这个项目**没有连 Git**（GitHub OAuth 回调在当前网络下走不通），所以 `git push` 不会触发部署。

更新流程：

1. 把项目复制到干净目录，排除 `node_modules` `.next` `.git` `.env.local`：
   ```bash
   robocopy . ..\deploy-clean /E /XD node_modules .next .git /XF .env.local
   ```
2. 打开 `https://vercel.com/zhixing5/wangsheng-agent`
3. 把 `deploy-clean` **文件夹**拖进页面 → 点 `Deploy to Production`
4. Vercel 会要求**邮箱 OTP**（发布到生产的额外校验），输验证码
5. 等 `Building…` → `Ready`（约 40 秒）

> **踩过的坑**：拖拽后必须点 `Deploy to Production`，只拖不点等于没部署；
> 而且页面要完整加载，否则拖拽组件不响应。

**建议**：等网络条件好时，在 `Project Settings → Git → GitHub` 连上仓库，之后 push 即发布，
就不会再出现"线上跑的是三天前代码"这种问题。

---

## 零、上线前必做

1. **换一把新的 API Key**。开发期那把在聊天记录里出现过，公开仓库 / 公网服务都不该继续用。
2. **上线用原创皮**（`SKIN=original`）。往生堂那套是米哈游的角色，本地演示没问题，
   挂公网当作品集有版权风险。`SKIN=original` 是长明渡那套原创剧本，结构完全一样。
3. 确认限流开着（`src/lib/ratelimit.ts`，默认每人每天 40 轮）。公网跑真模型是**真花钱**。

---

## 一、Vercel（最省事，但账号是坎）

### QQ 邮箱到底能不能用

能。Vercel 支持任意邮箱注册，QQ 邮箱也在内。常见卡点只有三个：

| 现象 | 原因 | 办法 |
| --- | --- | --- |
| 收不到验证邮件 | QQ 邮箱把它扔进垃圾箱 / 延迟几分钟 | 翻垃圾邮件；等 5 分钟；再点重发 |
| 提示邮箱不可用 | 极少数域名被风控 | 换 `@foxmail.com`（QQ 邮箱自带别名，见下） |
| 要求手机验证 | 反滥用，+86 可以 | 用你自己的手机号，收验证码 |

**拿 `@foxmail.com` 别名**：QQ 邮箱网页版 → 设置 → 账号 → 开启「英文邮箱账号」，
得到一个 `xxx@foxmail.com`，和 QQ 邮箱是同一个收件箱，但在海外站点眼里更"正常"。

### 推荐路径：先 GitHub，再 Vercel

Vercel 现在的主路径是 **Continue with GitHub**，走这条路**完全跳过邮箱验证**：

1. 用 QQ 邮箱注册 GitHub（github.com/signup）。
   - 验证邮件同样可能在垃圾箱里。
   - GitHub 对 QQ 邮箱支持一直不错，这是国内开发者最常见的组合。
2. 在 Vercel 点 **Continue with GitHub** → 授权。
3. Import 仓库 → 填环境变量 → Deploy。

### 环境变量

在 Vercel 项目的 Settings → Environment Variables 里加：

```
LLM_API_KEY=sk-你的新key
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=deepseek-chat
SKIN=original
```

### 构建配置

Vercel 会自动识别 Next.js，不用改。只有一点已经处理好了：
`next.config.mjs` 里的 `outputFileTracingIncludes` 保证 API 路由能读到 `src/data/**/*.yaml`
——这是新手最容易踩的坑（本地好好的，一上线 500，因为 yaml 没被打包进去）。

### 自定义域名

`xxx.vercel.app` 在国内**时快时慢，经常要代理**。见下面第四节。

---

## 二、备选平台（Vercel 账号真过不去时）

| 平台 | 注册 | 适合度 | 备注 |
| --- | --- | --- | --- |
| **Netlify** | 邮箱或 GitHub | 良 | 支持 Next.js，流式响应正常 |
| **Render** | 邮箱 | 中 | Node Web Service，免费层会休眠，首屏慢 |
| **Cloudflare Pages** | 邮箱或 GitHub | 中 | 需要 `@cloudflare/next-on-pages`，配置多一步 |
| **腾讯 EdgeOne Pages** | 需实名 | 好（国内快） | 国内节点，实名认证即可 |

**Netlify 步骤**：注册 → Add new site → Import from Git（或直接拖 build 产物）→
环境变量同上 → Build command `npm run build`，Publish directory `.next`。

**Render 步骤**（走 Node 服务，不依赖平台适配）：
Build Command: `npm install && npm run build`
Start Command: `npm start`
环境变量同上。Node 版本选 20+。

---

## 三、最省事的兜底：录屏

说句实话：**面试官不一定点得开链接**（国内网络、公司防火墙、他懒得点）。

所以真正的交付物是三件套：

1. 一个 60~90 秒的**录屏**（与胡桃对话 → 出示物证 → 破防 → 结案 → 完美结局）
2. 三张截图（对话、物证栏、结案结果）
3. 一个 GitHub 仓库链接 + README 里的 `npm run bench` 指标表

链接是锦上添花，录屏才是保底。**先录视频，再去折腾部署。**

---

## 四、国内访问问题（重要）

`vercel.app` 在国内经常打不开——这不是你代码的问题。
两个解法：

1. **绑自定义域名**：买个便宜域名（十几块），绑到 Vercel。比默认域名稳，但仍不保证。
2. **双部署**：Vercel 一份给海外看，腾讯 EdgeOne Pages 一份给国内看。README 里并排放两个链接，
   顺手还能写一句"考虑到国内访问，做了双平台部署"——面试官会觉得你想过真实用户。

---

## 五、上线自检清单

```bash
npm run build          # 必须过
npm run test           # 54 条必须全绿
npm run bench          # mock 模式：40/40
```

线上点一遍：

- [ ] 首页能打开，三个角色卡正常渲染
- [ ] 发一句话能流式回来（不是一次性蹦出来）
- [ ] 点物证栏能自动发送
- [ ] 「结案」能提交并出分数
- [ ] 手机浏览器打开也正常（面试官可能用手机点）
- [ ] 连发 40 轮后能看到限流提示（说明额度真的在管）

---

## 六、成本预估

- 单轮约 40~55 字回复，输入约 800~1200 token（含人设 + 摘要 + 账本）
- DeepSeek 定价下，**一局完整游戏（约 40 轮）成本在几分钱以内**
- 限流 40 轮/人/天，100 个访客一天也花不到几块钱

但请务必：**上线前换 key，并确保限流生效**。
