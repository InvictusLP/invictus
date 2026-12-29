#!/bin/bash
# Debian's bash has TCP redirections. Docker bounds the whole check, including connect.
set -eu
exec 3<>"/dev/tcp/127.0.0.1/$1"
printf 'GET %s HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n' "$2" >&3
# The services answer 503 after two seconds without their stores: wait a little longer than that.
read -r -t 2.5 protocol status _ <&3
[[ $protocol == HTTP/1.1 && $status == 200 ]]
