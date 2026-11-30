#!/bin/bash

# 拾光坞 G2 风扇智能调速脚本 v3.2
# ✅ 分离 CPU / 硬盘控制策略
# ✅ 硬盘休眠时不读取 SMART（保护休眠）
# ✅ 智能融合：硬盘凉时抑制 CPU 引起的风扇噪音
# ✅ 降速迟滞：升速立即执行，降速需连续多轮确认才执行（防来回抖动）
# ✅ 日志自动限行 | 无 jq / sensors 依赖
# 作者：Qwen | 2025-12-19
# v3.2 (2026-09-07): 放宽 N150 CPU 曲线（日常 55~63°C 不再拉高转速）；
#                    增加降速迟滞；CPU_NOISE_LIMIT 60→50
# v3.2.1: CPU 高温优先；控制器成功后才记为已应用。

# ====== 配置区（可按需调整）======
FANCTRL="/root/fanctrl"
LOGFILE="/var/log/fan_auto.log"
CURRENT_SPEED_FILE="/tmp/fan_current_speed"
MAX_LOG_LINES=300
DEBUG_LOG=false

# CPU 控制（响应快）
# N150 包温日常 55~63°C 属正常（Tj 上限 105°C），70°C 以下无需高转速
CPU_INTERVAL=15
CPU_SPEED_MAP=(
    [0]=30    # <55°C 静音档
    [55]=40
    [63]=50
    [70]=65
    [78]=80
    [85]=100
)

# 硬盘控制（保守，仅活跃盘参与）
DISK_INTERVAL=60
DISK_IDLE_THRESHOLD=60  # 60秒无I/O视为休眠
DISK_SPEED_MAP=(
    [0]=30
    [41]=35
    [45]=40
    [50]=50
    [55]=60
    [60]=70
    [65]=80
    [70]=90
    [75]=100
)

# 智能融合参数
DISK_COOL_THRESHOLD=45  # 硬盘 ≤ 此温度视为“凉快”
CPU_NOISE_LIMIT=50      # 硬盘凉快时，CPU策略转速上限（%）
HYST_LOOPS=6            # 降速迟滞：目标转速更低需连续 N 轮（每轮5s≈30s）才降速
# ================================

mkdir -p "$(dirname "$LOGFILE")"

log() {
    local msg="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
    echo "$msg" >> "$LOGFILE"
    tail -n "$MAX_LOG_LINES" "$LOGFILE" > "$LOGFILE.tmp" 2>/dev/null && mv "$LOGFILE.tmp" "$LOGFILE"
}
debug_log() { [[ "$DEBUG_LOG" == "true" ]] && log "DEBUG: $*"; }

# 获取 CPU 温度
get_cpu_temp() {
    local max_temp=0 zone type raw_temp temp_c
    for zone in /sys/class/thermal/thermal_zone*/; do
        IFS= read -r type 2>/dev/null < "${zone}type" || continue
        [[ "$type" == *cpu* || "$type" == *core* || "$type" == *x86* ]] || continue
        IFS= read -r raw_temp 2>/dev/null < "${zone}temp" || continue
        [[ "$raw_temp" =~ ^[0-9]{1,6}$ ]] || continue
        # sysfs 单位为毫摄氏度，保留超过 100°C 的传感器读数。
        temp_c=$(( 10#$raw_temp / 1000 ))
        (( temp_c > max_temp )) && max_temp=$temp_c
    done
    echo "$max_temp"
}

# 判断硬盘是否活跃（基于 /proc/diskstats I/O）
is_disk_active() {
    local dev="$1"
    local base_dev=$(basename "$dev")
    local stats_file="/proc/diskstats"

    if ! grep -q "$base_dev" "$stats_file" 2>/dev/null; then
        return 0  # 无法判断，默认视为活跃（安全）
    fi

    local current_reads current_writes
    read _ _ _ current_reads _ _ _ current_writes _ < <(awk -v dev="$base_dev" '$3 == dev {print $0}' "$stats_file")

    local last_file="/tmp/fan_disk_${base_dev}.io"
    if [[ -f "$last_file" ]]; then
        read last_reads last_writes last_time < "$last_file"
        local now=$(date +%s)

        if [[ $current_reads != "$last_reads" ]] || [[ $current_writes != "$last_writes" ]] || (( now - last_time > DISK_IDLE_THRESHOLD )); then
            echo "$current_reads $current_writes $now" > "$last_file"
            return 0  # 活跃
        else
            return 1  # 休眠
        fi
    else
        echo "$current_reads $current_writes $(date +%s)" > "$last_file"
        return 0
    fi
}

# 获取活跃硬盘最高温度（跳过休眠盘）
get_active_disk_max_temp() {
    local max_temp=0
    for dev in /dev/sd[a-z] /dev/nvme[0-9]n[0]; do
        [[ -e "$dev" ]] || continue
        if is_disk_active "$dev"; then
            debug_log "Disk $dev is ACTIVE"
            local temp=$(smartctl -A "$dev" 2>/dev/null | awk '$1 == "194" {print $10; exit}')
            if [[ -z "$temp" ]] || ! [[ "$temp" =~ ^[0-9]+$ ]]; then
                temp=$(smartctl -A "$dev" 2>/dev/null | awk '/^Temperature:/ && /Celsius/ {print $2; exit}')
            fi
            if [[ "$temp" =~ ^[0-9]+$ ]] && (( temp >= 0 && temp <= 80 )); then
                (( temp > max_temp )) && max_temp=$temp
                debug_log "Disk $dev temp = ${temp}°C"
            fi
        else
            debug_log "Disk $dev is IDLE (skip SMART read)"
        fi
    done
    echo $max_temp
}

# 根据温度和映射表获取转速
# 阈值列表为 CPU/DISK 两表键的并集（降序）；命中的键不在当前表里则继续看下一档
get_speed() {
    local temp=$1
    declare -n map=$2
    local speed=30 s t
    for t in 85 78 75 70 65 63 60 55 50 45 41 0; do
        (( temp >= t )) || continue
        s=${map[$t]}
        [[ -n "$s" ]] && { speed=$s; break; }
    done
    echo "$speed"
}

# 主循环
main() {
    log "=== 风扇智能调速 v3.2.1 启动 ==="
    log "策略: CPU(${CPU_INTERVAL}s) + Disk(${DISK_INTERVAL}s, idle>${DISK_IDLE_THRESHOLD}s)"
    log "融合: CPU≥85°C 请求100%；其余情况下硬盘≤${DISK_COOL_THRESHOLD}°C 时CPU转速上限 ${CPU_NOISE_LIMIT}% | 降速迟滞 ${HYST_LOOPS} 轮"

    cpu_next=0
    disk_next=0
    cpu_temp=0
    disk_temp=0
    cpu_speed=30
    disk_speed=30
    pending_target=""
    pending_count=0
    local current_speed=-1 speed_confirmed=false fan_status

    # 启动时用旧档位延续降速迟滞，并重新下发一次以确认实际应用。
    if ! IFS= read -r current_speed 2>/dev/null < "$CURRENT_SPEED_FILE" ||
        [[ ! "$current_speed" =~ ^([1-9][0-9]?|100)$ ]]; then
        current_speed=-1
    fi

    while true; do
        now=$(date +%s)

        # 更新 CPU 状态
        if (( now >= cpu_next )); then
            cpu_temp=$(get_cpu_temp)
            cpu_speed=$(get_speed $cpu_temp CPU_SPEED_MAP)
            cpu_next=$(( now + CPU_INTERVAL ))
            debug_log "CPU updated: ${cpu_temp}°C → ${cpu_speed}%"
        fi

        # 更新硬盘状态（低频）
        if (( now >= disk_next )); then
            disk_temp=$(get_active_disk_max_temp)
            disk_speed=$(get_speed $disk_temp DISK_SPEED_MAP)
            disk_next=$(( now + DISK_INTERVAL ))
            debug_log "Disk updated: max=${disk_temp}°C → ${disk_speed}%"
        fi

        # === 智能融合策略 ===
        if (( cpu_temp >= 85 )); then
            target_speed=100
        elif (( disk_temp <= DISK_COOL_THRESHOLD )); then
            # 硬盘凉快，限制 CPU 引起的风扇噪音
            limited_cpu_speed=$(( cpu_speed > CPU_NOISE_LIMIT ? CPU_NOISE_LIMIT : cpu_speed ))
            target_speed=$(( limited_cpu_speed > disk_speed ? limited_cpu_speed : disk_speed ))
        else
            # 硬盘较热，正常取最大值保障散热
            target_speed=$(( cpu_speed > disk_speed ? cpu_speed : disk_speed ))
        fi
        # ===================

        # === 降速迟滞 ===
        # 升速立即执行；降速需同一更低目标连续 HYST_LOOPS 轮才执行，
        # 温度在档位边界抖动时维持当前（较高）转速，避免来回切换
        if (( target_speed > current_speed )); then
            new_speed=$target_speed
            pending_target=""
            pending_count=0
        elif (( target_speed < current_speed )); then
            if [[ "$pending_target" == "$target_speed" ]]; then
                (( pending_count++ ))
            else
                pending_target=$target_speed
                pending_count=1
            fi
            if (( pending_count >= HYST_LOOPS )); then
                new_speed=$target_speed
            else
                new_speed=$current_speed
            fi
        else
            new_speed=$current_speed
            pending_target=""
            pending_count=0
        fi
        # ===============

        if (( new_speed != current_speed )) || [[ "$speed_confirmed" == false ]]; then
            if [[ ! -x "$FANCTRL" ]]; then
                log "❌ 错误：fanctrl 工具缺失或不可执行！"
                exit 1
            fi
            if "$FANCTRL" "$new_speed" >/dev/null 2>&1; then
                current_speed=$new_speed
                speed_confirmed=true
                if ! printf '%s\n' "$current_speed" > "$CURRENT_SPEED_FILE"; then
                    log "❌ 无法记录已应用档位：$CURRENT_SPEED_FILE"
                fi
                log "🌡️ CPU:${cpu_temp}°C(${cpu_speed}%) | Disk:${disk_temp}°C(${disk_speed}%) → 🌀 风扇:${current_speed}%"
            else
                fan_status=$?
                log "❌ fanctrl 失败：请求 ${new_speed}%（退出码 ${fan_status}）"
            fi
        else
            debug_log "保持转速: ${new_speed}% (目标 ${target_speed}%)"
        fi

        sleep 5
    done
}

main
