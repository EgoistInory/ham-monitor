#!/usr/bin/env bash
set -euo pipefail

LABEL="com.ham.monitor"
TARGET_PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
UID_NUM="$(id -u)"

# 1. 从当前用户 launchd 会话注销定时任务（兼容新旧 macOS）
if launchctl bootout "gui/${UID_NUM}/${LABEL}" 2>/dev/null; then
  echo "已通过 launchctl bootout 注销定时任务: ${LABEL}"
elif [[ -f "${TARGET_PLIST}" ]] && launchctl unload "${TARGET_PLIST}" 2>/dev/null; then
  echo "已通过 launchctl unload 注销定时任务: ${LABEL}"
else
  echo "当前会话未加载定时任务（或已停止）: ${LABEL}"
fi

# 2. 删除用户级 LaunchAgent 配置文件，防止重启后再次被系统拉起
if [[ -f "${TARGET_PLIST}" ]]; then
  rm -f "${TARGET_PLIST}"
  echo "已删除配置文件: ${TARGET_PLIST}"
else
  echo "配置文件不存在，无需删除: ${TARGET_PLIST}"
fi

# 3. 验证已彻底移除
if launchctl list | grep -Fq "${LABEL}"; then
  echo "警告：launchctl list 中仍存在 ${LABEL}，请手动检查。" >&2
  exit 1
fi

echo "清理完成：macOS launchd 定时任务 (${LABEL}) 已彻底移除。"
echo "说明：本脚本不会删除项目内的历史证据与日报（data/evidence/、data/ham_events.sqlite3、data/reports/）。"
