# Read-only hdc shell. Only aggregate fields cross the device boundary.
exec 2>/dev/null
LC_ALL=C; export LC_ALL
set -f  # Split proc fields on whitespace only, never expand a filename pattern.
proc=/proc
name=$1
no() { printf 'NOT_RUN %s\n' "$1"; exit 0; }
metrics=${2:-full}
case "$metrics" in full|basic) ;; *) no invalid_metrics;; esac
command -v pidof >/dev/null || no pidof_missing
if [ "$metrics" = full ]; then command -v ls >/dev/null || no ls_missing; fi
lookup() { pidof "$name"; }
uint() { case "$1" in ''|*[!0-9]*) return 1;; *) return 0;; esac; }
stats() {
    # Match this PID and strip through the LAST ') ': comm can contain parentheses and spaces.
    # Redirection/open failure is distinct from an opened file with incomplete/invalid fields.
    row=''; IFS= read -r row || [ -n "$row" ] || return 0
    case "$row" in "$pid ("*") "*) ;; *) return 0;; esac
    set -- ${row##*) }
    [ "$#" -ge 20 ] || return 0
    case "$1" in Z|X|x) printf 'exited\n'; return 0;; [a-zA-Z]) ;; *) return 0;; esac
    uint "${12}" && uint "${13}" && uint "${20}" || return 0
    printf '%s %s %s\n' "${12}" "${13}" "${20}"
}
stat_failure() {
    again=$(lookup) || no target_lost
    [ "$again" = "$pid" ] || no target_changed
    no "$1"
}
pid=$(lookup) || no target_unavailable
uint "$pid" || no target_not_unique
first=$(stats < "$proc/$pid/stat") || stat_failure stat_read_failed
[ "$first" != exited ] || no target_exited
set -- $first
[ "$#" = 3 ] || stat_failure stat_invalid_format
start=$3
rss=''; threads=''
while read -r key value unit extra; do
    case "$key" in
        VmRSS:) uint "$value" && [ "$unit" = kB ] && [ -z "$extra" ] || no status_unavailable; rss=$value;;
        Threads:) uint "$value" && [ -z "$unit$extra" ] || no status_unavailable; threads=$value;;
    esac
done < "$proc/$pid/status" || no status_unavailable
[ -n "$rss" ] && [ -n "$threads" ] && [ "$threads" -gt 0 ] || no status_unavailable
# Preserve ls exit status: an unlistable fd directory is NOT a valid zero sample.
if [ "$metrics" = full ]; then
    fds=$(ls -1 "$proc/$pid/fd") || no fd_read_failed
    fdcount=0
    for fd in $fds; do uint "$fd" || no fd_invalid_format; fdcount=$((fdcount + 1)); done
fi
up_row=''; { IFS= read -r up_row || [ -n "$up_row" ]; } < "$proc/uptime" || no clock_read_failed
set -- $up_row
cr=$(printf '\r')
up=${1%"$cr"}
[ -n "$up" ] || no clock_invalid_format
case "$up" in *.*) uint "${up%%.*}" && uint "${up#*.}" || no clock_invalid_format;; *) uint "$up" || no clock_invalid_format;; esac
last=$(stats < "$proc/$pid/stat") || stat_failure stat_read_failed
[ "$last" != exited ] || no target_exited
set -- $last
[ "$#" = 3 ] || stat_failure stat_invalid_format
again=$(lookup) || no target_lost
[ "$start" = "$3" ] && [ "$again" = "$pid" ] || no target_changed
if [ "$metrics" = full ]; then
    printf 'FULL %s %s %s %s %s %s %s %s\n' "$pid" "$start" "$up" "$rss" "$threads" "$1" "$2" "$fdcount"
else
    printf 'BASIC %s %s %s %s %s %s %s\n' "$pid" "$start" "$up" "$rss" "$threads" "$1" "$2"
fi
