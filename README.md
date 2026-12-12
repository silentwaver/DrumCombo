# 鼓动连打 DrumCombo — Windows 桌面架子鼓练习软件

**Tauri 2 + React + Rust** 本地离线桌面应用：鼓谱工作台、节拍器、课程系统、音频节拍分析、PDF 鼓谱、MIDI 电子鼓、练习记录与备份。

## 当前功能

- **鼓谱工作台**：DrumScore 统一模型、scoreQuery 双向转换（scoreQuery 黄金测试全通过）、按钮化网格编辑、网格与五线谱左右手标记（播放时高亮当前手法）、超长鼓谱模式（512 小节虚拟化渲染）、MIDI 导入、伴奏音频同步播放（含自动同步点识别）
- **节拍器**：Rust 采样时钟调度（运行中改配置即时生效）、4 种音色含鼓组采样与男女声数拍
- **课程库**：自定义课程文件树（类别/鼓谱管理）；内置课程待完善
- **音频分析**：Beat This ONNX 本机推理（probe 实验验证管线，合成测试 20/20 拍）
- **PDF 鼓谱**：pdf.js 渲染 + 音频对齐播放（页-时间锚点自动翻页）
- **MIDI**：midir 输入、GM 映射实时触发、捕捉记录入练习库
- **练习管理**：SQLite 记录/统计/仪表盘、备份恢复
- **训练计划 / 训练日历**：计划按鼓谱保存训练参数（目标与起始 BPM、预计时长、重复次数、备注），日历以月/周/日三视图排任务；任务从计划勾选添加或单独添加鼓谱，拖拽改期，点击即复用鼓谱工作台练习并在结束后自动回写任务状态
- **数据仓库**：鼓谱库/课程库/变速任务导出为单个 JSON 包（含层级结构与鼓谱本体），换设备或分享后按同名冲突三选一导入（跳过/覆盖/保留两者）

## 目录结构

- `src/` — React + TypeScript 前端（Vite、Tailwind、Zustand、React Router）
- `src-tauri/` — Rust 后端（audio 引擎/scheduler、score 模型与转换、analysis、midi、courses、practice、SQLite 迁移）
- `assets/` — 鼓组与语音采样；`assets/models/` 未纳入版本库（见文末）

## 开发运行

```bash
npm install
npm run tauri dev      # 开发
npm run tauri build    # NSIS 安装包
```

## 资产未纳入版本库（克隆后必读）

本仓库**不含** `assets/models/` 与 `models/` 目录：节拍分析特征矩阵为第三方素材且未获授权，htdemucs 分轨权重为 CC-BY-NC-4.0，均不可再分发。

克隆后需自行准备下列未随仓库提供的资产并放到对应路径，应用才能完整运行：

| 路径 | 内容 | 来源 / 许可 |
|---|---|---|
| `assets/models/beat_this/` | Beat This ONNX + `hann.f32` / `mel.f32` | 权重 MIT（CPJKU）；特征矩阵需自备或自研等价矩阵 |
| 分轨模型 ONNX | 应用内「导入 Demucs ONNX」导入到用户数据目录 | 个人使用 |

未准备上述资产时：前端与 Rust 后端可正常编译；音频分析（需模型与特征矩阵）、分轨转录（需导入模型）不可用。
