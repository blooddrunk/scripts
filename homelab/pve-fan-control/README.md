# 拾光坞 G2 PVE 风扇脚本备份

[auto_fan.sh](auto_fan.sh) 是 2026-11-28 从拾光坞 G2（Intel N150）PVE 宿主机导出的 v3.2.1 脚本。现有 `fan-control.service` 以 root 执行 `/root/auto_fan.sh`，脚本依赖宿主机的 `/root/fanctrl`、Bash 和用于活跃硬盘的 `smartctl`。

## 调速策略

- CPU 每 15 秒采样一次，已确认实际使用的传感器为 `x86_pkg_temp`。CPU ≥85°C 时请求 100%，有效的 >100°C 读数继续参与判断。
- CPU 低于 85°C 时沿用原静音曲线。硬盘最高温度 ≤45°C 时，CPU 对目标档位的贡献上限为 50%。硬盘较热时取 CPU 与硬盘档位中的较高值。
- 硬盘每 60 秒检查一次，沿用基于 `/proc/diskstats` 的活跃判定，跳过判定为休眠的硬盘的 SMART 读取。
- 升速在目标更新后直接下发。连续 6 轮得到同一个更低目标才降速，每轮约 5 秒。
- `fanctrl` 返回成功后才更新 `/tmp/fan_current_speed`，并在 `/var/log/fan_auto.log` 记录已应用档位。服务启动时会重新下发一次档位，旧记录用于延续降速迟滞。

## 2026-11-28 验证记录

| 模拟输入 | v3.2.1 结果 |
| --- | --- |
| CPU 84.999°C，硬盘 29°C | 请求 50% |
| CPU 85°C，硬盘 29°C | 请求 100%，v3.2 请求 50% |
| CPU 104°C，硬盘休眠 | 保留 104°C，请求 100%，跳过 SMART |
| CPU 59°C，硬盘 29°C | 请求 40% |
| CPU 从 85°C 回落至 54°C | 第 6 轮降至 30%，短暂回落时保持 100% |
| `fanctrl` 连续两次返回退出码 7 | 旧档位保持 40%，第三次成功后更新为 100% |

10:16:18（台北时间）仅重启了 `fan-control.service`。启动日志记录 CPU 包温 63°C 和已应用的 50% 档，档位文件也为 50%。32 秒后服务仍为 `active (running)`，自动重启次数为 0，CPU 包温为 56°C。宿主机及虚拟机未重启，未进行升温压测。PVE 未提供可读的 RPM 接口，50% 是控制器接受的档位。

## 从仓库恢复 v3.2.1

通过已验证主机密钥的 SSH 连接，把仓库中的 `auto_fan.sh` 复制到 PVE 的 `/root/auto_fan.sh.incoming`。在 PVE 上以 root 执行以下命令，校验文件并确认现有服务的 `ExecStart` 为 `/root/auto_fan.sh`。

```bash
printf '%s\n' 'a60b4c6c39afe11bcf4e5078994f19ecbf2bc78a9e2cd8ac623d1ce216927708  /root/auto_fan.sh.incoming' |
  sha256sum -c - &&
  bash -n /root/auto_fan.sh.incoming &&
  test -x /root/fanctrl &&
  command -v smartctl &&
  systemctl cat fan-control.service
```

检查通过后，备份现有脚本，替换脚本并只重启风扇服务。

```bash
backup=$(mktemp /root/auto_fan.sh.bak.XXXXXXXX) &&
  cp -a -- /root/auto_fan.sh "$backup" &&
  printf 'Backup: %s\n' "$backup" &&
  tmp=$(mktemp /root/.auto_fan.install.XXXXXXXX) &&
  install -o root -g root -m 0755 -- /root/auto_fan.sh.incoming "$tmp" &&
  mv -T -- "$tmp" /root/auto_fan.sh &&
  systemctl restart fan-control.service &&
  systemctl is-active fan-control.service
```

复查服务、日志、已应用档位和可用的实际转速。若服务启动失败或日志出现控制器错误，恢复刚才生成的备份。

```bash
systemctl show fan-control.service -p ActiveState -p SubState -p NRestarts
journalctl -u fan-control.service -n 25 --no-pager
tail -n 25 /var/log/fan_auto.log
cat /tmp/fan_current_speed
for input in /sys/class/hwmon/hwmon*/fan*_input /sys/class/thermal/cooling_device*/fan_speed_rpm; do
  if [ -r "$input" ]; then printf '%s: %s RPM\n' "$input" "$(cat "$input")"; fi
done
```

## 回滚到修补前的 v3.2

以下备份保存在 PVE 上。回滚其他部署时，将 `backup` 换成该次部署生成的备份路径。

```bash
backup=/root/auto_fan.sh.bak.20261128-101234
tmp=$(mktemp /root/.auto_fan.rollback.XXXXXXXX) &&
  cp -a -- "$backup" "$tmp" &&
  mv -T -- "$tmp" /root/auto_fan.sh &&
  systemctl restart fan-control.service &&
  systemctl is-active fan-control.service
```
