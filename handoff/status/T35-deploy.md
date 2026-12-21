# T35 · Hermes 离线迁移回归与依赖清单

范围仅限现有离线归档、WSL 临时目录安装和归档内 Python 包。保留实际安装和个人配置，不连接网关。

## 已验收的边界

接续 [T34 离线归档](../INDEPENDENCE.md#t34--离线归档与恢复)。本轮在已有 Ubuntu x86_64、Python 3.14.4 和 bubblewrap 0.11.1 上，用 SHA256 为 54192f29b8b4b8e5450e61d30ffc997aad41b4b2741e30314b3c50a9481c10be 的内部归档复测。错误摘要被拒绝。

- 直接调用 Restore-Hermes.ps1 使用的 Bundle-Hermes.py 恢复函数，将安装目标重定向到 WSL 新建私有临时目录。源代码树 LICENSE 的 SHA256 为 15557f5853f3906298ffc1da1b977def39b65bd7f7c63d6cc3d5161ea5c505e3。
- 在临时解包目录和原子安装后的目录各执行了一次断网 bubblewrap 探针。原 /opt/openagent 不可见，ACP 与 MCP stdio 模块可导入，实际 ACP initialize 返回协议版本 1。
- 再次安装触发已有路径拒绝，逐项比对目录列表和文件 SHA256 一致。只移除本轮临时安装，旁边的随机样本文件及其内容不变，退出后本轮临时工作区不存在。
- 未在新机器或干净发行版中测试，未执行模型任务，未测试正式卸载、升级或回退。此脚本不能用作生产卸载器。未修改实际 /opt/openagent。

## 复测

项目根目录用 PowerShell 7 运行。脚本使用 WSL root 以执行现有安装器的首装检查，目标固定在独立临时目录。默认使用 T34 归档和固定摘要，换包时同时传入 -Archive 和可信来源的 -ExpectedSha256。

~~~powershell
$r = ./scripts/Test-HermesMigration.ps1
$r.checks
$r.packages | Where-Object { $_.review.Count } | Format-List
$r | ConvertTo-Json -Depth 10
~~~

## 许可材料待核对

87 个 Python 分发包中 4 项需要补充核对。直接回查同一归档的原始记录得到下列信息。

- agent-client-protocol 0.9.0 的 METADATA 未提供可提取标签，包内 licenses/LICENSE 文件头为 Apache License Version 2.0。
- resvg_py 0.5.0 同样缺少标签，licenses/LICENSE 有版权行和 MIT 风格授权措辞，尚未核对完整条款。
- fetch-use 0.4.0 和 firecrawl-anydoc 0.2.5 的元数据声明 MIT，RECORD 内没有找到独立许可文本。后者含原生库和 CycloneDX 清单，还须核对其传递依赖。

下表按 METADATA 的 License-Expression、License 分类、License 首行顺序提取。文件数为 RECORD 列出的元数据目录或包安装根下以 LICENSE、LICENCE、COPYING、NOTICE 开头的文件数量。脚本的 notices 字段保留路径和各文件 SHA256。空白复核栏仅表示上述字段检查未报缺项。未覆盖桌面应用、系统库、嵌入资源、所有原生依赖及分发条款审核。

| Python 包 | 版本 | 元数据声明 | 文件数 | 复核标记 |
|---|---|---|---:|---|
| agent-client-protocol | 0.9.0 |  | 1 | license-label |
| aiohappyeyeballs | 2.7.1 | Python Software Foundation License | 1 |  |
| aiohttp | 3.14.5 | Apache-2.0 AND MIT | 2 |  |
| aiosignal | 1.4.0 | Apache Software License | 1 |  |
| annotated-doc | 0.0.7 | MIT | 1 |  |
| annotated-types | 0.8.0 | MIT | 1 |  |
| anyio | 4.16.0 | MIT | 1 |  |
| attrs | 26.1.0 | MIT | 1 |  |
| browser-harness | 0.1.16 | MIT | 1 |  |
| cdp-use | 1.4.5 | MIT License | 1 |  |
| certifi | 2026.11.20 | Mozilla Public License 2.0 (MPL 2.0) | 1 |  |
| cffi | 2.1.1 | MIT-0 | 1 |  |
| charset-normalizer | 3.5.3 | MIT | 1 |  |
| click | 8.5.1 | BSD-3-Clause | 1 |  |
| croniter | 6.2.4 | MIT | 1 |  |
| cryptography | 50.0.2 | Apache-2.0 OR BSD-3-Clause | 3 |  |
| defusedxml | 0.7.1 | Python Software Foundation License | 1 |  |
| distro | 1.9.0 | Apache Software License | 1 |  |
| fastapi | 0.168.3 | MIT | 1 |  |
| fetch-use | 0.4.0 | MIT License | 0 | license-file |
| fire | 0.7.1 | Apache-2.0 | 1 |  |
| firecrawl-anydoc | 0.2.5 | MIT | 0 | license-file |
| frozenlist | 1.8.0 | Apache-2.0 | 1 |  |
| h11 | 0.16.0 | MIT License | 1 |  |
| httpcore | 1.0.9 | BSD-3-Clause | 1 |  |
| httpcore2 | 2.18.1 | BSD-3-Clause | 1 |  |
| httptools | 0.8.0 | MIT | 3 |  |
| httpx | 0.28.1 | BSD License | 1 |  |
| httpx2 | 2.18.1 | BSD-3-Clause | 1 |  |
| idna | 3.22 | BSD-3-Clause | 1 |  |
| Jinja2 | 3.1.6 | BSD License | 1 |  |
| jiter | 0.21.0 | MIT | 1 |  |
| jsonschema | 4.26.0 | MIT | 1 |  |
| jsonschema-specifications | 2025.9.1 | MIT | 1 |  |
| Markdown | 3.11.4 | BSD-3-Clause | 1 |  |
| markdown-it-py | 4.4.0 | MIT License | 2 |  |
| MarkupSafe | 3.0.4 | BSD-3-Clause | 1 |  |
| mcp | 2.3.0 | MIT License | 1 |  |
| mcp-types | 2.3.0 | MIT License | 1 |  |
| mdurl | 0.1.2 | MIT License | 1 |  |
| multidict | 7.3.0 | Apache-2.0 | 1 |  |
| nemo-relay | 1.0.0 | Apache-2.0 | 2 |  |
| openai | 2.54.0 | Apache Software License | 1 |  |
| opentelemetry-api | 1.46.2 | Apache-2.0 | 1 |  |
| packaging | 26.4 | Apache-2.0 OR BSD-2-Clause | 3 |  |
| pathspec | 1.1.1 | Mozilla Public License 2.0 (MPL 2.0) | 1 |  |
| pillow | 13.0.0 | MIT-CMU | 1 |  |
| pillow_heif | 1.9.0 | BSD-3-Clause | 2 |  |
| prompt_toolkit | 3.0.53 | BSD License | 1 |  |
| propcache | 0.5.4 | Apache-2.0 | 2 |  |
| psutil | 7.2.2 | BSD-3-Clause | 1 |  |
| ptyprocess | 0.7.0 | ISC License (ISCL) | 1 |  |
| pycparser | 3.12 | BSD-3-Clause | 1 |  |
| pydantic | 2.14.4 | MIT | 1 |  |
| pydantic_core | 2.50.5 | MIT | 1 |  |
| Pygments | 2.21.0 | BSD-2-Clause | 1 |  |
| PyJWT | 2.15.1 | MIT | 1 |  |
| pypng | 0.20220715.0 | MIT License | 1 |  |
| python-dateutil | 4.0.0 | BSD-3-Clause | 1 |  |
| python-dotenv | 1.2.4 | BSD-3-Clause | 1 |  |
| python-multipart | 0.0.37 | Apache-2.0 | 1 |  |
| qrcode | 7.4.2 | BSD License | 1 |  |
| referencing | 0.37.0 | MIT | 1 |  |
| requests | 2.34.2 | Apache Software License | 2 |  |
| resvg_py | 0.5.0 |  | 1 | license-label |
| rich | 14.3.4 | MIT License | 1 |  |
| rpds-py | 2026.9.1 | MIT | 1 |  |
| ruamel.yaml | 0.18.16 | MIT license | 1 |  |
| ruamel.yaml.clib | 0.2.15 | MIT License | 1 |  |
| sniffio | 1.3.1 | MIT License / Apache Software License | 3 |  |
| snowballstemmer | 3.2.1 | BSD-3-Clause | 1 |  |
| socksio | 1.0.0 | MIT License | 1 |  |
| sse-starlette | 4.0.1 | BSD-3-Clause | 1 |  |
| starlette | 1.11.2 | BSD-3-Clause | 1 |  |
| termcolor | 3.4.0 | MIT | 1 |  |
| tomli_w | 1.2.0 | MIT License | 1 |  |
| tqdm | 4.70.2 | MPL-2.0 AND MIT | 1 |  |
| truststore | 0.10.5 | MIT | 1 |  |
| typing_extensions | 4.16.0 | PSF-2.0 | 1 |  |
| typing-inspection | 0.4.5 | MIT | 1 |  |
| tzdata | 2026.6 | Apache-2.0 | 2 |  |
| urllib3 | 2.8.1 | MIT | 1 |  |
| uvicorn | 0.58.0 | BSD-3-Clause | 1 |  |
| watchfiles | 1.3.0 | MIT License | 1 |  |
| wcwidth | 0.9.6 | MIT License | 1 |  |
| websockets | 15.0.1 | BSD License | 1 |  |
| yarl | 1.25.1 | Apache-2.0 | 2 |  |
