# edgetunnel 2.1 · JAXHA 修复分支

本分支基于 [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel/tree/fc73682)，维护网络传输、订阅生成和本地回归测试。默认传输为 **WebSocket（WS）**。本分支与 `main` 分别维护，源码和测试结果以当前分支为准。

[入口源码](./_worker.js) · [更新记录](./CHANGELOG) · [回归测试](./tests/worker.test.mjs) · [传输基准](./tests/transfer-bench.cjs) · [许可证](./LICENSE)

> [!IMPORTANT]
> 运行前请先确认服务商允许预期用途。[Cloudflare 自助订阅协议](https://www.cloudflare.com/terms/) 对 VPN 及类似代理服务设有限制。若控制台显示 `Your Pages project has been blocked`，请按通知联系平台复核。更改文件名、传输协议或 gRPC 开关无法解除项目封锁。

## 本分支改了什么

| 版本 | 改动 | 验证范围 |
|---|---|---|
| [`ea8a66e`](https://github.com/JAXHA/edgetunnel/commit/ea8a66e) | gRPC 和 DNS 增量拆帧、TCP 竞速连接清理、KV 短缓存、Clash 原生 YAML | 分片与合包、响应长度、并发读取、订阅解析 |
| [`6040f25`](https://github.com/JAXHA/edgetunnel/commit/6040f25) | 修复 [#1962](https://github.com/cmliu/edgetunnel/issues/1962) 的 IPv6 地址格式，处理 [#1966](https://github.com/cmliu/edgetunnel/issues/1966) 的 TLS 超时、SSTP 流结束和 XHTTP 关闭异常 | TCP 回环、异常清理、完整帧和截断帧 |
| [`82f0cee`](https://github.com/JAXHA/edgetunnel/commit/82f0cee) | WS 和 gRPC 首块立即发送，减少合包复制，XHTTP 连续上传按负载切换原生流 | 数据顺序、取消、写入失败、上传和下载完整性 |
| [`bd12660`](https://github.com/JAXHA/edgetunnel/commit/bd12660) | 添加连接寿命、收发字节和本地 workerd 资源统计 | 只更新测试和文档，入口脚本与 `82f0cee` 相同 |

## 本地性能对比

**WS 和 gRPC 的首个有效响应更快，XHTTP 上传收益最明显。** 本次测试没有显示 WS 持续下载提速。公网速度还取决于运营商、出口、拥塞、TLS 和客户端实现。

下表对比上游 `fc73682` 和本分支 `82f0cee`。每一格按「原版 → 本分支」排列，取 9 轮中位数。首字节从客户端入口连接就绪后发送请求开始计时。

| 协议 | 首字节（ms） | 下载含等待（Mbps） | 下载正文（Mbps） | 上传（Mbps） |
|---|---:|---:|---:|---:|
| WS | 69.40 → 1.30 | 3316.67 → 3238.19 | 3583.61 → 3510.69 | 1173.37 → 1202.10 |
| XHTTP | 2.30 → 2.24 | 2986.55 → 6954.43 | 9005.73 → 7931.18 | 777.24 → 1965.96 |
| gRPC | 88.75 → 2.21 | 2072.23 → 2015.58 | 4117.31 → 3345.77 | 641.43 → 692.43 |

XHTTP 的下载总耗时缩短了，但从首批正文到达开始计时，速率下降约 12%。短文件尤其容易受等待时间和首批数据大小影响。

- 测试在 Windows 本机运行，使用 Node 26.13.1、Miniflare 5.20261217.1 和 ws 8.23.1。每个方向传输 4 MiB 随机数据，客户端每次写入 16 KiB。每组预热一次，随后轮换版本顺序。
- 加上中间版本 `ea8a66e`，三版三协议共 81 次正式传输，全部通过字节校验。目标端接受 162 条 TCP 连接，其中 81 条未收发应用数据，全部正常清理。三版都有双路拨号。
- 本机回环不经过公网、Cloudflare 边缘、TLS 或真实 HTTP/2。Windows 定时器精度也会放大小包等待差异。这组数字不能直接换算成用户的公网带宽或延迟。

## 文件与常见问题

| 现象 | 如何判断 |
|---|---|
| 首页为空白 404，访问 `/works.js` 却返回 JavaScript | 文件被当作静态资源公开。Pages 高级模式要求输出目录根部有准确命名的 [`_worker.js`](./_worker.js)。若曾上传含敏感信息的文件，请撤下公开副本并轮换已暴露的凭据。 |
| 页面提示缺少管理员配置或 KV | 当前入口也可能主动返回 404。检查响应正文、生产和预览环境的变量及 `KV` 绑定，区分缺少配置与静态文件未命中。 |
| 管理面板提示当前域名未列入节点域名 | 面板访问域名与订阅域名列表可以不同。若这是预期配置，可以保留。域名提示本身不能判断连接速度。 |
| 面板已保存域名，刷新后又恢复 | 环境变量 `HOST` 会覆盖 KV 的 `HOSTS`。先确定由哪个配置来源管理域名。 |
| GitHub 已更新，线上仍是老版本 | Git 集成只跟踪项目所选分支。直接上传的项目不会随 Git 推送更新。带哈希前缀的网址对应具体部署。 |

[Pages 高级模式](https://developers.cloudflare.com/pages/functions/advanced-mode/) · [直接上传](https://developers.cloudflare.com/pages/get-started/direct-upload/) · [预览部署](https://developers.cloudflare.com/pages/configuration/preview-deployments/)

### 域名与配置来源

管理页面路径是 `/admin`，界面由外部静态站点提供。页面提示与当前请求域名有关，使用自定义域名时也要核对所选环境。

1. 设置了环境变量 `HOST` 时，程序读取其中的域名列表，以首项作为主机名。多个域名用英文逗号分隔，逗号后不加空格。
2. 未设置 `HOST` 时，主机名取自当前请求。订阅域名列表优先使用 KV 中 `config.json` 的 `HOSTS`，该字段缺失时回退到请求主机名。
3. 订阅令牌同时依赖主机名和用户 UUID。即使固定 UUID，切换主机名仍可能改变令牌。请勿把订阅地址、密码、API 密钥或完整配置粘贴到公开 issue。

<details>
<summary>上游管理面板示意图</summary>

![管理面板截图](./img.png)

</details>

## 环境变量与绑定

| 名称 | 默认值或用途 | 说明 |
|---|---|---|
| `ADMIN` | 后台凭据 | 使用独立强密码并按密钥管理。兼容旧配置时会尝试其他凭据字段。 |
| `KV` | 命名空间绑定 | 保存管理配置、地址列表与日志。它是绑定名，不能用同名字符串变量代替。 |
| `HOST` | 请求域名 | 设置后覆盖 KV 中的订阅域名列表。 |
| `KEY` | 快速订阅密钥 | 未固定 UUID 时修改该值或管理员密码会影响派生身份。 |
| `UUID` | 自动派生 | 显式值须为 UUIDv4。 |
| `URL` | 首页内容来源 | 仅使用可信来源，避免将请求头或查询参数转发给不受信任的第三方。 |
| `PROXYIP`、`GO2SOCKS5` | 上游连接配置 | 仅使用获授权的目标，避免在公开 URL 或日志中包含认证信息。 |
| `DEBUG` | `0` | 开启调试日志时注意保护请求信息。 |
| `OFF_LOG` | `0` | 设为 `1` 时关闭 KV 请求日志写入。 |
| `BEST_SUB` | `0` | 控制本地优选订阅生成器功能。 |
| `PRELOAD_RACE_DIAL` | `0` | 控制预加载竞速拨号。 |
| `TCP_CONCURRENT_DIAL` | `2` | 直连并发上限为 3。未显式设置时，代码对识别为中国移动的网络使用单路。 |
| `PROXY_CONCURRENT_DIAL` | `1` | 每批最多 3 路。额外连接会增加握手开销。 |
| `TCP_RACE_DELAY_MS` | `0` | 备用拨号间隔，取值 0–500 毫秒。 |
| `XHTTP_DIRECT_PIPE` | `0` | 默认按负载切换。250 毫秒内累计达到 64 KiB 后，已读数据写完再移交原生管道。设为 `1` 时首包后直接使用管道。 |
| `NATIVE_CLASH` | `0` | 控制本地原生 YAML 生成，可由当前请求的 `native` 参数覆盖。 |
| `NATIVE_XHTTP` | `0` | 仅作用于原生 VLESS 订阅。请求参数 `xhttp` 优先于此变量。 |

## 协议和客户端兼容性

项目保留 VLESS、Trojan 和 Shadowsocks。管理面板负责配置，`/sub` 负责生成订阅。普通订阅使用原有转换流程，`native=1` 选择原生通道，`native=0` 覆盖环境变量回到原流程。

- 默认组合为 VLESS、TLS 和 WS。XHTTP 使用 `stream-one`，默认 ALPN 为 `h2`。gRPC 要求链路支持相应协议。具体能力取决于客户端内核与运行平台，参见 [Mihomo 传输配置](https://wiki.metacubex.one/en/config/proxies/transport/) 和 [Cloudflare 协议说明](https://developers.cloudflare.com/workers/reference/protocols/)。
- 原生 Clash YAML 只支持本地地址库的普通地址记录，使用全局 `MATCH,PROXY` 规则。外部节点和自定义分流模板仍依赖原转换流程。手选组 `PROXY` 可选择 `AUTO`，探测的是单一站点延迟和可达性。
- 隧道内的 DNS 转发优先使用 DoH。失败时回退到原有 TCP DNS，回退段为明文。VLESS UDP 仅处理 DNS，原生配置默认关闭 UDP。

<details>
<summary>上游列出的客户端，未逐一真机验证</summary>

| 平台 | 客户端示例 |
| :--- | :--- |
| **Windows** | [v2rayN](https://github.com/2dust/v2rayN/releases)、[Hiddify](https://github.com/hiddify/hiddify-app/releases)、[FlClash](https://github.com/chen08209/FlClash/releases)、[mihomo-party](https://github.com/mihomo-party-org/clash-party/releases)、[Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev/releases)、[Clashmi](https://github.com/KaringX/clashmi/releases)、[FlyClash](https://github.com/GtxFury/FlyClash/releases)、[Karing](https://github.com/KaringX/karing/releases)、[Bettbox](https://github.com/appshubcc/Bettbox/releases) |
| **Android** | [v2rayNG](https://github.com/2dust/v2rayNG/releases)、[ClashMetaForAndroid](https://github.com/MetaCubeX/ClashMetaForAndroid/releases/)、[FlClash](https://github.com/chen08209/FlClash/releases)、[Clashmi](https://github.com/KaringX/clashmi/releases)、[Hiddify](https://github.com/hiddify/hiddify-app/releases)、[NekoBox](https://github.com/MatsuriDayo/NekoBoxForAndroid/releases)、[FlyClash](https://github.com/GtxFury/FlyClash/releases)、[Karing](https://github.com/KaringX/karing/releases)、[Bettbox](https://github.com/appshubcc/Bettbox/releases) |
| **iOS** | Surge、Shadowrocket、Stash、[Hiddify](https://github.com/hiddify/hiddify-app/releases)、Loon、Egern、[Clashmi](https://clashmi.app/download)、[Karing](https://karing.app/)、Quantumult X |
| **macOS** | [FlClash](https://github.com/chen08209/FlClash/releases)、[mihomo-party](https://github.com/mihomo-party-org/clash-party/releases)、[Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev/releases)、Surge、[Clashmi](https://clashmi.app/download)、[Karing](https://karing.app/)、[FlyClash](https://github.com/GtxFury/FlyClash/releases) |
| **鸿蒙** | [ClashBox](https://github.com/xiaobaigroup/ClashBox/releases) |

</details>

## 本地验证

在仓库根目录运行。测试依赖只供本地验证，源码不需要这些 npm 包。

```sh
npm install --no-save miniflare@5.20261217.1 ws@8.23.1 yaml@2.9.1
node --check _worker.js
node --unhandled-rejections=strict --test tests/worker.test.mjs tests/loopback-metrics.test.cjs
node tests/ipv6-loopback.cjs
node tests/bench.mjs
```

- [单元测试](./tests/worker.test.mjs) 与 [统计器测试](./tests/loopback-metrics.test.cjs) 合计 27 项。IPv6 回环测试要求本机支持 `::1`。
- [拆帧基准](./tests/bench.mjs) 单独测量处理开销。[构建脚本](./scripts/build.mjs) 通过 `node scripts/build.mjs` 生成 `dist/_worker.js`，只去除已知的末尾注释。文件体积变化不代表网速提升。

### 复现三版本对照

在含下列历史提交的完整 Git 仓库中运行 PowerShell 命令。仅有源码 ZIP 时，可用 `node tests/transfer-bench.cjs working` 测当前版本。

```powershell
$env:BENCH_MIB = '4'
$env:BENCH_CHUNK = '16384'
$env:BENCH_ROUNDS = '9'
$env:BENCH_RAW = '1'
$env:BENCH_RESOURCES = '1'
node tests/transfer-bench.cjs fc73682 ea8a66e 82f0cee > loopback-audit.jsonl
node tests/loopback-report.cjs loopback-audit.jsonl
```

[基准脚本](./tests/transfer-bench.cjs) 逐轮创建回环监听端口，核对上传和下载内容。[报告脚本](./tests/loopback-report.cjs) 从原始记录重新计算统计量。不要用本地直接回复的 HTTP 204 推断远端站点吞吐量。

| 指标 | 计算方式 |
|---|---|
| `firstMs`、`firstP95` | 排除客户端入口建连及协议响应头后的首个有效字节时间，分别报告 P50 和 P95。 |
| `downMbps`、`downloadBodyMbps` | 前者从发出下载指令计时，后者从收到首批正文计时。 |
| `upMbps`、`ackMs` | 上传截止于目标端收齐并验证字节，收到回执的等待另计。 |
| `BENCH_RESOURCES` | 设为 `1` 后，在 Windows 上用 PowerShell 7 读取本次启动的 workerd 子进程计数器。组前与组后的内存快照不能代表峰值。 |

## 特别鸣谢

感谢上游作者 [cmliu](https://github.com/cmliu/edgetunnel) 和下列贡献者。以下保留上游的赞助与引用信息。

### 💖 赞助支持 - 提供云服务器维持[订阅转换服务](https://sub.cmliussss.net/)
- [Yuusei Network](https://yuusei.io/)
- [VMRack](https://www.vmrack.net?ref_code=5Zk7eNhbgL7)

### 🛠 开源代码引用
- [zizifn/edgetunnel](https://github.com/zizifn/edgetunnel)
- [3Kmfi6HP/EDtunnel](https://github.com/6Kmfi6HP/EDtunnel)
- [SHIJS1999/cloudflare-worker-vless-ip](https://github.com/SHIJS1999/cloudflare-worker-vless-ip)
- [Stanley-baby](https://github.com/Stanley-baby)
- [ACL4SSR](https://github.com/ACL4SSR/ACL4SSR/tree/master/Clash/config)
- [股神](https://t.me/CF_NAT/38889)
- [Workers/Pages Metrics](https://t.me/zhetengsha/3382)
- [白嫖哥](https://t.me/bestcfipas)
- [Mingyu](https://github.com/ymyuuu/workers-vless)
- [ToiCF/CF-Workers-HTTPS](https://github.com/ToiCF/CF-Workers-HTTPS)
- [ToiCF/CF-Workers-TURN](https://github.com/ToiCF/CF-Workers-TURN)
- [ToiCF/CF-Workers-SoftEther](https://github.com/ToiCF/CF-Workers-SoftEther)
- [eooce](https://github.com/eooce/Cloudflare-proxy)
- [Sukka](https://ip.skk.moe/)
- [zhangtaile](https://github.com/cmliu/edgetunnel/pull/999)
- [1345695](https://github.com/1345695/edcloudwasm)
- [ToiCF/GrainTCP](https://github.com/ToiCF/GrainTCP)
- [xream](https://github.com/cmliu/edgetunnel/pull/1359)
- [ToiCF/CF-Workers-TGProxy](https://github.com/ToiCF/CF-Workers-TGProxy)

---

## ⚠️ 免责声明

1. 本项目（"edgetunnel"）仅供**教育、科学研究及个人安全测试**之目的。
2. 使用者在下载或使用本项目代码时，必须严格遵守所在地区的法律法规。
3. 作者 **cmliu** 对任何滥用本项目代码导致的行为或后果均不承担任何责任。
4. 本项目不对因使用代码引起的任何直接或间接损害负责。
5. 建议在测试完成后 24 小时内删除本项目相关部署。
