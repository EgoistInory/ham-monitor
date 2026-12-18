<div align="center">

# ham-monitor

**开源、100% 本地离线、隐私优先的室内被动声学监测与防篡改存证平台**
将夜间主观的“楼上又在吵”，转化为**不可篡改、多维互证、可隐私脱敏外发**的结构化证据链。

[![License: MIT](https://img.shields.io/badge/License-MIT-183B32.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-1D4E6B.svg)](pyproject.toml)
[![Local-First](https://img.shields.io/badge/Privacy-100%25%20Local%20Offline-1F7A53.svg)](docs/SECURITY_AND_PRIVACY.md)
[![Zero Node Build](https://img.shields.io/badge/Web%20Console-FastAPI%20%2B%20Zero%20Build-A34F39.svg)](DESIGN.md)

<br />

<img src="docs/screenshots/01-overview-light.png" alt="HAM Monitor 声学存证总览（日间卷宗纸主题）" width="100%" />

<sub><strong>声学存证总览（Archival Ivory 日间卷宗纸主题）</strong> — 统一 4 格聚焦指标带、SVG 频段声源环图、24 小时夜间高发分布与可点击存证台账</sub>

</div>

---

## 界面预览（Showcase）

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/02-forensic-drawer.png">
        <img src="docs/screenshots/02-forensic-drawer.png" alt="右侧滑出存证检验抽屉与波形寻址" width="100%" />
      </a>
      <p align="center"><sub><strong>右侧滑出存证检验抽屉</strong><br />点击表格任意行即刻展开：支持 HTTP 206 点击示波图寻址、默认 ≤250 Hz 脱敏试听、SHA-256 摘要与一键复核</sub></p>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/05-overview-dark.png">
        <img src="docs/screenshots/05-overview-dark.png" alt="深夜森林暗色模式" width="100%" />
      </a>
      <p align="center"><sub><strong>深夜值守暗色模式（Nocturnal Forest）</strong><br />专为凌晨卧室低照度核查调校的哑光深森暗色，原生适配暗黑音频控件，不刺眼、低焦虑</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/03-evidence-vault.png">
        <img src="docs/screenshots/03-evidence-vault.png" alt="声学证据库全屏示波与不可变哈希" width="100%" />
      </a>
      <p align="center"><sub><strong>声学证据库（Artifacts 分栏工作台）</strong><br />双频带（20–180Hz 撞击 / 300–4kHz 人声）示波包络、脱敏/原件快速切换、不可变 FLAC SHA-256 与追加哈希链</sub></p>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/04-export-dual-node.png">
        <img src="docs/screenshots/04-export-dual-node.png" alt="隐私脱敏包导出与双节点方位对比" width="100%" />
      </a>
      <p align="center"><sub><strong>隐私脱敏导出 & Phase 2 双节点对比</strong><br />一键生成零绝对路径、零清晰人声的脱敏 ZIP（附 OpenTimestamps 哈希清单）及 ceiling vs room_center 能量差对照</sub></p>
    </td>
  </tr>
</table>

<details>
<summary>如何一键运行演示沙箱并更新文档截图？</summary>

```bash
# 启动隔离演示沙箱（自动生成合成双频样本，绝不触碰真实 data/evidence/）
python scripts/run_web.py --demo --port 8765
# 浏览器打开 http://127.0.0.1:8765，按 Ctrl+K 可呼出快捷命令面板
```

</details>

---

## 需求对齐：为什么需要这个项目？

长期夜间邻里噪声（楼板蹦跳、拖拽、深夜喊麦喧哗等）的真实困境，往往不只是“听得到噪音”，而是以下五个结构性痛点：

| 真实痛点 / 深层需求 | 传统做法的局限 | `ham-monitor` 的闭环方案 |
| --- | --- | --- |
| **夜间免内耗** | 半夜惊醒手动举手机录像，长期摧毁睡眠与情绪 | 夜间时间窗无人值守 + 15s 内存环形预录 + 连续事件自动合并，早间 2 分钟完成复核 |
| **孤证天花板** | 零散手机录音难以证明长期性与规律性，缺乏前置劝阻依据 | 追加式 SHA-256 哈希链 + 外部互证台账（物业劝阻 / 社区调解 / 110 回执 / 邻居证言）+ 标准化日报 |
| **声源归因盲区** | 剪力墙结构存在低频斜向传导，单麦易被质疑“是你自家或马路声” | 声源排查清单 + 双频带拆解 + Phase 2 `ceiling` vs `room_center` 双节点粗窗能量差对比 |
| **隐私传播反噬** | 直接把含清晰人声的录音发群或发给房东，易触碰隐私红线 | 双流分离（原件仅本地留底）+ 一键导出脱敏 ZIP 包（`≤250 Hz` 低通消除人声可懂度 + 路径/手机号/房号遮蔽） |
| **预算与设备门槛** | 一上来买专业声级计或砸吊顶投入大、性价比低 | Tier 0（闲置笔记本/旧安卓机 0 成本）→ Tier 1（百元 USB 麦/双节点）→ Tier 2（校准测量麦 + CMA 衔接） |

---

## 核心特性

- **双流分离与无损留证**：原始 PCM 经 15 秒环形缓冲直接写为单声道无损 `FLAC`（零滤波、零修改）；所有双频带滤波（默认 `20–180 Hz` / 耳机麦避工频 `80–220 Hz` 与 `300–4000 Hz` 人声）与 20% 分位数动态基线仅在隔离分析副本中运行；内置 10 秒回调断流看门狗、拔麦自动重试、5 分钟心跳、`Near-Miss` 准超标遥测与早报运行健康审计。
- **防篡改哈希链 + 外部互证台账**：SQLite 严格隔离 `raw_evidence` / `algo_metrics` / `human_review`，每条事件写入 `SHA-256` 与链式 `chain_hash`，支持导出零音频 `TIMESTAMP_MANIFEST.txt` 供 OpenTimestamps 锚定存在时间。
- **隐私安全脱敏与心理声学试听**：自动清除本机绝对路径，正则遮蔽备注中的手机号与房号；8 阶零相位 `≤250 Hz` 低通彻底剥离清晰人声对话，Web 预览同步提供安全响度归一化与心理声学低频谐波增强，小喇叭也能听清楼板撞击节奏。
- **零构建依赖本地 Web 管理台（`v0.4`）**：FastAPI + 原生 ES Module 档案级工作台（默认仅监听 `127.0.0.1:8765`），内置 4 格聚焦指标带、**临睡前免打扰门控（一键暂停录证 30 分钟 / 立即恢复）**、**多日夜间复现热力图（Date × 时段矩阵）与一页纸维权摘要**、**双轨共享进度条无缝 A/B 切换播放器（`Space/M/T/J/K` 分诊快捷键 + 触发点直达）**、**勾选批量复核与一键误报清理**、`Ctrl+K` 快捷命令面板及日间卷宗纸 / 深夜森林暗色双主题。

---

## 文档导航

| 文档 | 内容说明 |
| --- | --- |
| [操作说明手册 (docs/OPERATIONS_GUIDE.md)](docs/OPERATIONS_GUIDE.md) | 多系统安装、Day 1 探针标定、夜间值守、早间 2 分钟复核 SOP、脱敏导出与排障 |
| [分级硬件选型指南 (docs/HARDWARE_TIERS.md)](docs/HARDWARE_TIERS.md) | Tier 0（0 成本）→ Tier 1（百元补强/双节点）→ Tier 2（专业校准与 CMA 衔接） |
| [问题边界与跨领域案例 (docs/PROBLEM_BOUNDARIES_AND_CASES.md)](docs/PROBLEM_BOUNDARIES_AND_CASES.md) | 声源归因盲区批判、孤证天花板、跨领域开源取证参考（NoiseCapture / ProofMode）与自查清单 |
| [架构与扩展契约 (docs/ARCHITECTURE.md)](docs/ARCHITECTURE.md) | 全栈分层架构、数据契约与 Phase 2/3 插件扩展点 |
| [前端设计系统 (DESIGN.md)](DESIGN.md) | 老钱档案级视觉 Token、排版层级、动效规范与双主题契约 |
| [数据安全与隐私红线 (docs/SECURITY_AND_PRIVACY.md)](docs/SECURITY_AND_PRIVACY.md) | 四条法律红线、脱敏自查清单与免责声明 |
| [现场实测模板 (docs/FIELD_TEST.md)](docs/FIELD_TEST.md) | 声学探针底噪与信噪比实测记录表 |

---

## 3 分钟快速开始

```bash
# 1. 创建虚拟环境并安装依赖（Linux 需先装 libportaudio2 libsndfile1；macOS 仅在轮子缺失时需 brew install portaudio）
python3 -m venv .venv
source .venv/bin/activate        # Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# 2. 立即体验本地 Web 管理控制台（使用隔离演示沙箱，不触碰正式证据库）
python scripts/run_web.py --demo
# 浏览器打开 http://127.0.0.1:8765 （按 Ctrl+K 呼出快捷命令面板；若 8765 被占用可加 --port 8766）

# 3. Day 1：检查麦克风并跑 60 秒现场声学探针（可加 --apply-config 交互确认后半自动写配置并留 .bak 备份）
python scripts/probe_mic.py --list-devices
python scripts/probe_mic.py --duration 60 --apply-config config/profiles/tier0_wired_headset_mic.yaml

# 4. Day 2：前台试运行监测主循环（忽略夜间时间窗，Ctrl+C 优雅落盘）
python scripts/run_monitor.py --ignore-schedule
# 若楼上脚步/拖拽偏轻，可使用高召回模板（搭配 Web 控制台批量复核与临睡免打扰门控）：
python scripts/run_monitor.py --daemon --config config/profiles/tier0_high_recall_headset.yaml -v

# 5. Day 3：长期夜间无人值守（macOS 推荐在已授权的终端运行 --daemon 昼伏夜出模式，内置拔麦自愈与避开 launchd TCC 静默静音）
python scripts/run_monitor.py --daemon --config config/profiles/tier0_wired_headset_mic.yaml -v
# （如环境已确认 launchd 不被 macOS 静音拦截，也可使用：bash deploy/install_launchd.sh；停用清理：bash deploy/uninstall_launchd.sh）

# 6. 启动正式本地管理台（连接 config/default.yaml 对应的正式证据库）
python scripts/run_web.py
```

### 常用命令行工具

```bash
# 全库哈希链与 FLAC 完整性审计
python scripts/review_event.py --verify-chain

# 人工复核打标（仅改 human_review，不动原始证据）
python scripts/review_event.py --event-id <event_id> --label upstairs_impact --notes "已书面反馈物业"

# 录入物业 / 社区 / 110 / 邻居外部互证记录
python scripts/log_corroboration.py --category property_notice --ref "WY-01" --summary "管家已登门劝阻"

# 导出隐私脱敏 ZIP 分享包
python scripts/export_share.py --date 2026-11-25 --include-lowpass-audio

# 导入备用手机/录音笔整晚离线音频并做双节点方位对比
python scripts/import_audio.py --input night.wav --start-time "2026-11-25T23:00:00+08:00" --node-id sensor_ceiling --location-tag ceiling
python scripts/compare_nodes.py --date 2026-11-25
```

## 运行自动化测试

```bash
pytest -v
```
