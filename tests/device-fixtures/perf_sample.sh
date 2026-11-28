# Executed by the host wrapper in an explicitly selected read-only hdc shell.
# Only aggregate fields cross the device boundary; never print ps, stat, fd names or stderr.
exec 2>/dev/null
LC_ALL=C; export LC_ALL
proc=/proc
name=$1
no() { printf 'NOT_RUN %s\n' "$1"; exit 0; }
lookup() { pidof "$name"; }
stats() {
    # Remove fields 1 and 2 through the final ') ' (comm may contain spaces/parens).
    awk '{sub(/^.*\) /, ""); if (NF >= 20 && $12 ~ /^[0-9]+$/ && $13 ~ /^[0-9]+$/ && $20 ~ /^[0-9]+$/) print $12, $13, $20}' "$proc/$pid/stat"
}
pid=$(lookup) || no target_unavailable
case "$pid" in ''|*[!0-9]*) no target_not_unique ;; esac
first=$(stats) || no stat_unavailable
set -- $first
[ "$#" = 3 ] || no stat_unavailable
start=$3
rss_threads=$(awk '$1=="VmRSS:" && $2 ~ /^[0-9]+$/ && $3=="kB" {r=$2;have=1} $1=="Threads:" && $2 ~ /^[0-9]+$/ {t=$2} END {if (have && t>0) print r, t}' "$proc/$pid/status") || no status_unavailable
set -- $rss_threads
[ "$#" = 2 ] || no status_unavailable
rss=$1; threads=$2
# ls must itself succeed; do not hide a permission error behind a successful wc pipeline.
fds=$(ls -1 "$proc/$pid/fd") || no fd_unavailable
fdcount=$(printf '%s\n' "$fds" | awk 'NF {if ($0 !~ /^[0-9]+$/) exit 1; n++} END {print n+0}') || no fd_unavailable
up=$(awk 'NR==1 && $1 ~ /^[0-9]+([.][0-9]+)?$/ {print $1}' "$proc/uptime") || no clock_unavailable
[ -n "$up" ] || no clock_unavailable
last=$(stats) || no target_changed
set -- $last
[ "$#" = 3 ] && [ "$start" = "$3" ] && [ "$(lookup)" = "$pid" ] || no target_changed
printf 'SAMPLE %s %s %s %s %s %s %s %s\n' "$pid" "$start" "$up" "$rss" "$fdcount" "$threads" "$1" "$2"
